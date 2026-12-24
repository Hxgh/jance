import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyUpdates, createGitReader, merge, statusSummary, sync } from "../scripts/sync-t3.mjs";

const file = "packages/shared/src/a.ts";
const manifestPath = "third-party/t3code/upstream.json";
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

test("T3 originals match the locked SHA-256 digests and every adapter records its purpose", () => {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const info = statusSummary(manifest);
  assert.deepEqual(info.missingFiles, []);
  assert.deepEqual(info.changedOriginals, [], "Originals must match the pinned upstream revision");
  assert.ok(info.originals > 0 && info.adapters > 0);
  assert.throws(() => statusSummary({ ...manifest, adapters: { [file]: " " } }), /适配说明/);
  assert.throws(() => statusSummary({ ...manifest, adapters: { "apps/web/src/jance/core/tabs.ts": "bad" } }), /同步路径/);
});

test("upstream sync merges separate edits and refuses conflicting ones", () => {
  const base = "A\nB\nC\nD\n";
  const local = base.replace("A", "local");
  assert.equal(merge(local, base, base), local);
  assert.equal(merge(local, base, base.replace("D", "new")), local.replace("D", "new"));
  assert.equal(merge(local, base, base.replace("A", "new")), null);
});

test("watched adapters and license changes require review before any writes", async () => {
  const manifest = { revision: "before", originals: {}, adapters: { [file]: "adapter" }, watch: ["LICENSE"] };
  const { updates, conflicts } = await sync(manifest, "after", async ref => ref, () => "before");
  assert.deepEqual(conflicts, ["LICENSE"]);
  assert.equal(updates.get(file)?.contents, "after");
});

test("sync refuses edited originals and stale digests even without upstream changes", async () => {
  const manifest = { revision: "base", originals: { [file]: sha256("base") }, adapters: {}, watch: [] };
  await assert.rejects(sync(manifest, "base", async () => "base", () => "local"), /锁定基线/);
  await assert.rejects(sync(manifest, "base", async () => "other", () => "other"), /锁定基线/);
  await assert.rejects(sync({ ...manifest, watch: [file] }, "base", async () => "base", () => "base"), /分类重叠/);
});

test("local git reader supports offline upstream diffing and status reporting", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jance-sync-repo-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  try {
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    mkdirSync(join(dir, "packages/shared/src"), { recursive: true });
    writeFileSync(join(dir, file), "v1\n");
    writeFileSync(join(dir, "LICENSE"), "MIT\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    const base = git("rev-parse", "HEAD");
    writeFileSync(join(dir, file), "v2\n");
    git("commit", "-q", "-am", "update");
    const reader = createGitReader(dir);
    const head = reader.resolveRef("main");
    const manifest = { revision: base, originals: { [file]: sha256("v1\n") }, adapters: {}, watch: ["LICENSE"] };
    const { updates, conflicts, manifest: candidate } = await sync(manifest, head, (rev, path) => reader.readFile(rev, path), () => "v1\n");
    assert.deepEqual(conflicts, []);
    assert.equal(updates.get(file)?.contents, "v2\n");
    assert.equal(candidate.originals[file], sha256("v2\n"));
    assert.equal(manifest.originals[file], sha256("v1\n"));

    const local = join(dir, "local");
    mkdirSync(join(local, "packages/shared/src"), { recursive: true });
    mkdirSync(join(local, "third-party/t3code"), { recursive: true });
    const previous = JSON.stringify(manifest);
    const readManifest = () => readFileSync(join(local, manifestPath), "utf8");
    writeFileSync(join(local, manifestPath), previous);
    writeFileSync(join(local, file), "v1\n");
    const verify = () => {
      const current = JSON.parse(readManifest());
      assert.equal(current.revision, head);
      assert.deepEqual(statusSummary(current, local).changedOriginals, []);
    };
    assert.throws(() => applyUpdates(local, updates, previous, candidate, () => {
      verify();
      throw new Error("build failed");
    }), /build failed/);
    assert.equal(readManifest(), previous);
    assert.equal(readFileSync(join(local, file), "utf8"), "v1\n");
    applyUpdates(local, updates, previous, candidate, verify);
    verify();
    writeFileSync(join(local, file), "edited\n");
    assert.deepEqual(statusSummary(candidate, local).changedOriginals, [file]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
