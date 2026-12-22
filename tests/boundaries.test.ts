import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, "third-party/t3code/upstream.json"), "utf8")) as {
  revision: string;
  files: string[];
  watch: string[];
};

const SHIMS = new Set([
  "apps/web/src/main.tsx",
  "apps/web/src/lib/utils.ts",
  "apps/web/src/hooks/useTheme.ts",
  "apps/web/src/components/ui/tooltip.tsx",
  "apps/web/src/components/files/delimitedTable.css",
]);

const JANCE_DOMAINS = new Set(["core", "shell", "explorer", "git", "viewers", "styles", "kit"]);

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(relative(root, full).replaceAll("\\", "/"));
  }
  return out;
}

function importsOf(path: string): string[] {
  const source = readFileSync(join(root, path), "utf8");
  return [...source.matchAll(/\b(?:import|export)\b[^"'`]*?\bfrom\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)]
    .map(match => match[1] ?? match[2]);
}

test("upstream manifest is valid, deduplicated, and all T3 auto-merged files stay isolated", () => {
  assert.match(manifest.revision, /^[a-f0-9]{40}$/);
  const overlap = manifest.files.filter(path => manifest.watch.includes(path));
  assert.deepEqual(overlap, [], `Duplicate paths in files and watch: ${overlap.join(", ")}`);
  assert.equal(new Set(manifest.files).size, manifest.files.length);
  assert.equal(new Set(manifest.watch).size, manifest.watch.length);

  for (const path of manifest.files) {
    assert.ok(existsSync(join(root, path)), `Missing upstream file: ${path}`);
    const source = readFileSync(join(root, path), "utf8");
    assert.ok(!/["']~\/jance\//.test(source), `Upstream file must not reference ~/jance: ${path}`);
    assert.ok(!/["']@tauri-apps\//.test(source), `Upstream file must not reference @tauri-apps: ${path}`);
  }
  for (const path of manifest.watch) {
    if (!existsSync(join(root, path))) continue;
    const source = readFileSync(join(root, path), "utf8");
    assert.ok(!/["']~\/jance\//.test(source), `Watched T3 file must not reference ~/jance: ${path}`);
    assert.ok(!/["']@tauri-apps\//.test(source), `Watched T3 file must not reference @tauri-apps: ${path}`);
  }
});

test("packages/shared/src and apps/web/src outside jance/ contain only tracked T3 files and shims", () => {
  const tracked = new Set([...manifest.files, ...manifest.watch]);
  const sharedUntracked = walk(join(root, "packages/shared/src")).filter(path => !tracked.has(path));
  assert.deepEqual(sharedUntracked, [], `Untracked files in packages/shared/src: ${sharedUntracked.join(", ")}`);

  const webFiles = walk(join(root, "apps/web/src")).filter(path => !path.startsWith("apps/web/src/jance/"));
  const unowned = webFiles.filter(path => !tracked.has(path) && !SHIMS.has(path));
  assert.deepEqual(unowned, [], `Jance-authored files belong under apps/web/src/jance/: ${unowned.join(", ")}`);
});

test("T3 components/ and lib/ stay free of ~/jance and @tauri-apps; hooks/useTheme bridges only kit/settings", () => {
  const leaks: string[] = [];
  for (const dir of ["apps/web/src/components", "apps/web/src/lib"]) {
    for (const path of walk(join(root, dir))) {
      const source = readFileSync(join(root, path), "utf8");
      if (/["']~\/jance\/|["']@tauri-apps\//.test(source)) leaks.push(path);
    }
  }
  assert.deepEqual(leaks, [], `Upstream components/lib must not import Jance or Tauri: ${leaks.join(", ")}`);
  for (const path of walk(join(root, "apps/web/src/hooks"))) {
    for (const imp of importsOf(path)) {
      assert.ok(!imp.startsWith("@tauri-apps/"), `Hook shim must not import @tauri-apps directly: ${path} -> ${imp}`);
      if (imp.startsWith("~/jance/")) {
        assert.equal(imp, "~/jance/kit/settings", `Hook shim may only bridge kit/settings: ${path} -> ${imp}`);
      }
    }
  }
});

test("Jance business zone maintains flat 6-domain layout and strict acyclic layering", () => {
  const entries = readdirSync(join(root, "apps/web/src/jance"), { withFileTypes: true });
  for (const entry of entries) {
    assert.ok(entry.isDirectory() && JANCE_DOMAINS.has(entry.name),
      `Unexpected entry in apps/web/src/jance/: ${entry.name}`);
  }

  for (const path of walk(join(root, "apps/web/src/jance/styles"))) {
    assert.ok(path.endsWith(".css"), `Non-CSS file in styles/: ${path}`);
  }

  for (const path of walk(join(root, "apps/web/src/jance/kit"))) {
    if (!/\.(?:ts|tsx)$/.test(path)) continue;
    for (const imp of importsOf(path)) {
      assert.ok(!imp.startsWith("~/") && !imp.startsWith("../"),
        `tauri-kit file must stay host-agnostic (${path} -> ${imp})`);
    }
  }

  for (const path of walk(join(root, "apps/web/src/jance/core"))) {
    if (!/\.(?:ts|tsx)$/.test(path)) continue;
    for (const imp of importsOf(path)) {
      assert.ok(!/^\.\.\/(?:shell|explorer|git|viewers)\//.test(imp) && !imp.startsWith("~/components/"),
        `core/ must not depend on UI domains (${path} -> ${imp})`);
    }
  }

  for (const domain of ["explorer", "git", "viewers"]) {
    for (const path of walk(join(root, "apps/web/src/jance", domain))) {
      if (!/\.(?:ts|tsx)$/.test(path)) continue;
      for (const imp of importsOf(path)) {
        assert.ok(!/^\.\.\/shell\//.test(imp),
          `${domain}/ must not import shell/ (${path} -> ${imp})`);
      }
    }
  }
});

test("tauri-kit frontend and Rust foundations match their tracked SHA-256 manifests", () => {
  for (const dir of ["apps/web/src/jance/kit", "src-tauri/src/kit"]) {
    const manifestFile = join(root, dir, ".tauri-kit.json");
    assert.ok(existsSync(manifestFile), `Missing tauri-kit manifest: ${dir}/.tauri-kit.json`);
    const tracked = JSON.parse(readFileSync(manifestFile, "utf8")) as Record<string, string>;
    const actual = readdirSync(join(root, dir)).filter(name => name !== ".tauri-kit.json").sort();
    assert.deepEqual(actual, Object.keys(tracked).sort(), `Unexpected or missing files in ${dir}`);
    for (const [name, expected] of Object.entries(tracked)) {
      const digest = createHash("sha256").update(readFileSync(join(root, dir, name))).digest("hex");
      assert.equal(digest, expected, `Unapproved local modification in ${dir}/${name}; sync via tauri-kit`);
    }
  }
});

test("Vite build wires readerModules into both main and worker pipelines", () => {
  assert.ok(existsSync(join(root, "scripts/reader-modules.ts")));
  const config = readFileSync(join(root, "vite.config.ts"), "utf8");
  assert.match(config, /plugins:\s*\[[^\]]*readerModules\(\)/);
  assert.match(config, /worker:\s*\{[^}]*plugins:\s*\(\)\s*=>\s*\[[^\]]*readerModules\(\)/);
});
