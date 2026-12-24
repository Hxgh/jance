import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const manifestPath = "third-party/t3code/upstream.json";
const read = path => readFileSync(path, "utf8");
const sha256 = contents => createHash("sha256").update(contents).digest("hex");

function syncFiles({ originals, adapters, watch }) {
  const files = [...Object.keys(originals), ...Object.keys(adapters)];
  if (new Set([...files, ...watch]).size !== files.length + watch.length) {
    throw new Error("T3 清单分类重叠");
  }
  for (const path of files) {
    if (!/^(?:apps\/web\/src\/(?!jance\/)|packages\/shared\/src\/)[\w./-]+$/.test(path) ||
        path.split("/").some(part => !part || part === "." || part === "..")) {
      throw new Error("无效的 T3 同步路径: " + path);
    }
    if (Object.hasOwn(adapters, path) && !adapters[path]?.trim()) {
      throw new Error("缺少 T3 适配说明: " + path);
    }
  }
  return files;
}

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

export function createGitReader(repoDir) {
  const repo = resolve(repoDir);
  return {
    resolveRef(ref = "HEAD") {
      return execFileSync("git", ["-C", repo, "rev-parse", "--verify", ref], {
        encoding: "utf8", timeout: 10000,
      }).trim();
    },
    async readFile(ref, path) {
      const { stdout } = await promisify(execFile)("git", ["-C", repo, "show", `${ref}:${path}`], {
        maxBuffer: 16 * 1024 * 1024,
      });
      return stdout;
    },
  };
}

export function statusSummary(manifest, repoRoot = root) {
  const files = syncFiles(manifest);
  const missingFiles = files.filter(path => !existsSync(join(repoRoot, path)));
  const changedOriginals = Object.keys(manifest.originals).filter(path =>
    !missingFiles.includes(path) && sha256(readFileSync(join(repoRoot, path))) !== manifest.originals[path]);
  const localWatch = manifest.watch.filter(path => existsSync(join(repoRoot, path)));
  const upstreamOnlyWatch = manifest.watch.filter(path => !existsSync(join(repoRoot, path)));
  return {
    revision: manifest.revision,
    originals: Object.keys(manifest.originals).length,
    adapters: Object.keys(manifest.adapters).length,
    changedOriginals,
    watch: manifest.watch.length,
    localWatch: localWatch.length,
    upstreamOnlyWatch,
    missingFiles,
  };
}

export async function sync(manifest, next, get, readLocal) {
  const originals = { ...manifest.originals };
  const updates = new Map();
  const conflicts = [];
  const changed = [];
  await Promise.all([...syncFiles(manifest), ...manifest.watch].map(async path => {
    const [base, incoming] = await Promise.all([get(manifest.revision, path), get(next, path)]);
    if (Object.hasOwn(originals, path)) {
      // Verify even when upstream has not changed. Never bless local edits as a new baseline.
      if (sha256(base) !== originals[path] || readLocal(path) !== base) {
        throw new Error("T3 原件与锁定基线不同: " + path);
      }
      if (base !== incoming) {
        changed.push(path);
        originals[path] = sha256(incoming);
        updates.set(path, { local: base, contents: incoming });
      }
      return;
    }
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
  return { updates, conflicts, changed, manifest: { ...manifest, revision: next, originals } };
}

function parseArgs(argv) {
  let check = false;
  let status = false;
  let from = process.env.T3_UPSTREAM_REPO || "";
  let ref;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--check") check = true;
    else if (arg === "--status") status = true;
    else if (arg === "--from") {
      from = argv[++i] || "";
      if (!from) throw new Error("--from 需要本地 t3code 仓库路径");
    } else if (arg.startsWith("--from=")) {
      from = arg.slice(7);
      if (!from) throw new Error("--from 需要本地 t3code 仓库路径");
    } else if (arg.startsWith("--") || ref) {
      throw new Error("用法: pnpm sync:t3 [--status | --check] [--from <local-repo>] [40位SHA或ref]");
    } else {
      ref = arg;
    }
  }
  if (!from && ref && !/^[a-f0-9]{40}$/.test(ref)) {
    throw new Error("远程模式仅接受 40 位提交 SHA；分支/标签名请配合 --from <local-repo>");
  }
  return { check, status, from, ref };
}

async function main() {
  const local = path => read(join(root, path));
  const previous = local(manifestPath);
  const manifest = JSON.parse(previous);
  const { check, status, from, ref } = parseArgs(process.argv.slice(2));
  if (status) {
    const info = statusSummary(manifest);
    console.log(`T3 Code 基线: ${info.revision}`);
    console.log(`原件 originals: ${info.originals} 项（SHA-256 不符 ${info.changedOriginals.length} 项）；三方合并 adapters: ${info.adapters} 项`);
    console.log(`观察列表 watch: ${info.watch} 项（本地适配 ${info.localWatch} 项，纯上游触发 ${info.upstreamOnlyWatch.length} 项）`);
    if (info.missingFiles.length) {
      console.error("缺失文件:", info.missingFiles.join(", "));
      process.exitCode = 1;
    }
    if (info.changedOriginals.length) {
      console.error("原件与锁定基线不同:", info.changedOriginals.join(", "));
      process.exitCode = 1;
    }
    return;
  }

  let target;
  let get;
  if (from) {
    const reader = createGitReader(from);
    target = reader.resolveRef(ref || "HEAD");
    get = (rev, path) => reader.readFile(rev, path);
  } else {
    target = ref ?? execFileSync("git", ["ls-remote", "https://github.com/pingdotgg/t3code.git", "refs/heads/main"], {
      encoding: "utf8", timeout: 30000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    }).split("\t")[0];
    // Bound concurrent TLS connections as the list of tracked components grows.
    const downloads = new Map();
    const slots = Array(3).fill(Promise.resolve());
    get = (rev, path) => {
      const url = "https://raw.githubusercontent.com/pingdotgg/t3code/" + rev + "/" + path;
      if (!downloads.has(url)) {
        const slot = downloads.size % slots.length;
        slots[slot] = slots[slot].then(() => download(url));
        downloads.set(url, slots[slot]);
      }
      return downloads.get(url);
    };
  }
  if (!/^[a-f0-9]{40}$/.test(target)) throw new Error("Invalid upstream revision");
  console.log(manifest.revision, "→", target);
  const { changed, updates, conflicts, manifest: candidate } = await sync(manifest, target, get, local);
  for (const path of changed.sort()) {
    console.log(conflicts.includes(path) ? "REVIEW" : Object.hasOwn(manifest.originals, path) ? "UPDATE" : "MERGE", path);
  }
  if (conflicts.length) {
    console.error("上游改动需要人工适配，本地文件和版本保持原样。");
    console.error(from
      ? `git -C ${resolve(from)} diff ${manifest.revision}..${target} -- ${conflicts.join(" ")}`
      : "https://github.com/pingdotgg/t3code/compare/" + manifest.revision + "..." + target);
    process.exitCode = 2;
    return;
  }
  if (check || target === manifest.revision) {
    console.log("已检查", syncFiles(manifest).length + manifest.watch.length, "个上游文件，未写入。");
    return;
  }

  // Boundary tests must check the new files against the new hashes in the same transaction.
  applyUpdates(root, updates, previous, candidate, () => {
    for (const script of ["check:public", "test", "build"]) {
      if (process.env.npm_execpath) {
        execFileSync(process.execPath, [process.env.npm_execpath, "run", script], { cwd: root, stdio: "inherit" });
      } else {
        execFileSync("pnpm", ["run", script], { cwd: root, stdio: "inherit" });
      }
    }
  });
  console.log("已同步", updates.size, "个文件。");
}

export function applyUpdates(repoRoot, updates, previous, candidate, verify) {
  const files = new Map(updates);
  files.set(manifestPath, { local: previous, contents: JSON.stringify(candidate, null, 2) + "\n" });
  const local = path => read(join(repoRoot, path));
  for (const [path, item] of files) {
    if (local(path) !== item.local) throw new Error("同步期间文件已更改 " + path);
  }
  try {
    for (const [path, item] of files) writeFileSync(join(repoRoot, path), item.contents);
    verify();
  } catch (error) {
    for (const [path, item] of files) {
      if (local(path) === item.contents) writeFileSync(join(repoRoot, path), item.local);
    }
    throw error;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
