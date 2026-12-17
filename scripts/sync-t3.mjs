import { execFile, execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const manifestPath = join(root, "third-party/t3code/upstream.json");
const read = path => readFileSync(path, "utf8");

export function merge(local, base, next) {
  if (base === next || local === next) return local;
  if (local === base) return next;
  const dir = mkdtempSync(join(tmpdir(), "jance-sync-"));
  try {
    const files = [local, base, next].map((contents, i) => {
      const path = join(dir, String(i));
      writeFileSync(path, contents);
      return path;
    });
    const result = spawnSync("git", ["merge-file", "-p", "--diff3", ...files], { encoding: "utf8" });
    if (result.error) throw result.error;
    if (result.status !== 0) return null;
    return result.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function download(url) {
  const { stdout } = await promisify(execFile)("curl", ["-fsSL", "--retry", "2", "--retry-all-errors", "--max-time", "25", url]);
  return stdout;
}

export async function sync(manifest, next, get, readLocal) {
  const updates = new Map();
  const conflicts = [];
  const changed = [];
  await Promise.all([...manifest.files, ...manifest.watch].map(async path => {
    const [base, incoming] = await Promise.all([get(manifest.revision, path), get(next, path)]);
    if (base === incoming) return;
    changed.push(path);
    if (manifest.watch.includes(path)) {
      conflicts.push(path);
      return;
    }
    const local = readLocal(path);
    const contents = merge(local, base, incoming);
    if (contents === null) conflicts.push(path);
    else if (contents !== local) updates.set(path, { local, contents });
  }));
  return { updates, conflicts, changed };
}

async function main() {
  const manifest = JSON.parse(read(manifestPath));
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  const sha = args.find(arg => !arg.startsWith("--"));
  if (args.some(arg => arg.startsWith("--") && arg !== "--check") || (sha && !/^[a-f0-9]{40}$/.test(sha))) {
    throw new Error("pnpm sync:t3 [--check] [40-character SHA]");
  }
  const target = sha ?? execFileSync("git", ["ls-remote", "https://github.com/pingdotgg/t3code.git", "refs/heads/main"], {
    encoding: "utf8", timeout: 30000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  }).split("\t")[0];
  if (!/^[a-f0-9]{40}$/.test(target)) throw new Error("Invalid upstream revision");
  console.log(manifest.revision, "→", target);
  const local = path => read(join(root, path));
  // Bound concurrent TLS connections as the list of tracked components grows.
  const downloads = new Map();
  const slots = Array(3).fill(Promise.resolve());
  const result = await sync(manifest, target, (ref, path) => {
    const url = "https://raw.githubusercontent.com/pingdotgg/t3code/" + ref + "/" + path;
    if (!downloads.has(url)) {
      const slot = downloads.size % slots.length;
      slots[slot] = slots[slot].then(() => download(url));
      downloads.set(url, slots[slot]);
    }
    return downloads.get(url);
  }, local);
  const { changed, updates, conflicts } = result;
  for (const path of changed.sort()) console.log(conflicts.includes(path) ? "REVIEW" : "MERGE", path);
  if (conflicts.length) {
    console.error("上游改动需要人工适配，本地文件和版本保持原样。");
    console.error("https://github.com/pingdotgg/t3code/compare/" + manifest.revision + "..." + target);
    process.exitCode = 2;
    return;
  }
  if (check || target === manifest.revision) {
    console.log("已检查", manifest.files.length + manifest.watch.length, "个上游文件，未写入。");
    return;
  }

  for (const [path, item] of updates) {
    if (local(path) !== item.local) throw new Error("同步期间文件已更改 " + path);
  }
  try {
    for (const [path, item] of updates) writeFileSync(join(root, path), item.contents);
    for (const script of ["test", "build"]) {
      if (process.env.npm_execpath) {
        execFileSync(process.execPath, [process.env.npm_execpath, "run", script], { cwd: root, stdio: "inherit" });
      } else {
        execFileSync("pnpm", ["run", script], { cwd: root, stdio: "inherit" });
      }
    }
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, revision: target }, null, 2) + "\n");
  } catch (error) {
    for (const [path, item] of updates) {
      if (local(path) === item.contents) writeFileSync(join(root, path), item.local);
    }
    throw error;
  }
  console.log("已同步", updates.size, "个文件。");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
