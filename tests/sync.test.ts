import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGitReader, merge, statusSummary, sync } from "../scripts/sync-t3.mjs";

test("upstream sync merges separate edits and refuses conflicting ones", () => {
  const base = "A\nB\nC\nD\n";
  const local = base.replace("A", "local");
  assert.equal(merge(local, base, base), local);
  assert.equal(merge(local, base, base.replace("D", "new")), local.replace("D", "new"));
  assert.equal(merge(local, base, base.replace("A", "new")), null);
});

test("watched adapters and license changes require review before any writes", async () => {
  const manifest = { revision: "before", files: ["tree"], watch: ["LICENSE"] };
  const { updates, conflicts } = await sync(manifest, "after", async ref => ref, () => "before");
  assert.deepEqual(conflicts, ["LICENSE"]);
  assert.equal(updates.get("tree")?.contents, "after");
});

test("local git reader supports offline upstream diffing and status reporting", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jance-sync-repo-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  try {
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    writeFileSync(join(dir, "a.ts"), "v1\n");
    writeFileSync(join(dir, "LICENSE"), "MIT\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    const base = git("rev-parse", "HEAD");
    writeFileSync(join(dir, "a.ts"), "v2\n");
    git("commit", "-q", "-am", "update");
    const reader = createGitReader(dir);
    const head = reader.resolveRef("main");
    const manifest = { revision: base, files: ["a.ts"], watch: ["LICENSE"] };
    const { updates, conflicts } = await sync(manifest, head, (rev, path) => reader.readFile(rev, path), () => "v1\n");
    assert.deepEqual(conflicts, []);
    assert.equal(updates.get("a.ts")?.contents, "v2\n");
    const info = statusSummary(JSON.parse(readFileSync("third-party/t3code/upstream.json", "utf8")));
    assert.deepEqual(info.missingFiles, []);
    assert.ok(info.files >= 20);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
