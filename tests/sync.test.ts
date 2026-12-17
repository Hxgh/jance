import test from "node:test";
import assert from "node:assert/strict";
import { merge, sync } from "../scripts/sync-t3.mjs";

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
