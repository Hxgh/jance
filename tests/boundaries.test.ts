import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, "third-party/t3code/upstream.json"), "utf8")) as {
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

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(relative(root, full).replaceAll("\\", "/"));
  }
  return out;
}

test("all T3 auto-merged upstream files exist and never import Jance or Tauri", () => {
  for (const path of manifest.files) {
    assert.ok(existsSync(join(root, path)), `Missing upstream file: ${path}`);
    const source = readFileSync(join(root, path), "utf8");
    assert.ok(!/["']~\/jance\//.test(source), `Upstream file must not reference ~/jance: ${path}`);
    assert.ok(!/["']@tauri-apps\//.test(source), `Upstream file must not reference @tauri-apps: ${path}`);
  }
});

test("apps/web/src outside jance/ contains only tracked T3 upstream files and declared shims", () => {
  const tracked = new Set([...manifest.files, ...manifest.watch]);
  const webFiles = walk(join(root, "apps/web/src")).filter(path => !path.startsWith("apps/web/src/jance/"));
  const unowned = webFiles.filter(path => !tracked.has(path) && !SHIMS.has(path));
  assert.deepEqual(unowned, [], `Jance-authored files belong under apps/web/src/jance/: ${unowned.join(", ")}`);
});

test("components/ stays completely free of ~/jance and @tauri-apps imports", () => {
  const componentFiles = walk(join(root, "apps/web/src/components"));
  const leaks: string[] = [];
  for (const path of componentFiles) {
    const source = readFileSync(join(root, path), "utf8");
    if (/["']~\/jance\/|["']@tauri-apps\//.test(source)) leaks.push(path);
  }
  assert.deepEqual(leaks, [], `T3 components must not import Jance or Tauri directly: ${leaks.join(", ")}`);
});
