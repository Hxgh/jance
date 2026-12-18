import test from "node:test";
import assert from "node:assert/strict";
import { buildDiffFileTreeRows, diffItemId, diffStats } from "../apps/web/src/jance/git/diffFileTree.logic.ts";

test("partially staged files have one tree path and two independent scroll targets", () => {
  const files = [true,false].map(staged => ({ path:"src/a.ts", status:"M", staged }));
  assert.deepEqual(buildDiffFileTreeRows(files).map(row => row.path),["src/","src/a.ts"]);
  assert.notEqual(diffItemId(files[0]),diffItemId(files[1]));
});

test("Pierre diff rows preserve directories and collapse descendants", () => {
  const rows = buildDiffFileTreeRows([
    { path: "src/a.ts", status: "M", staged: false },
    { path: "src/lib/b.ts", status: "?", staged: false },
  ]);
  assert.deepEqual(rows.map(row => row.path), ["src/", "src/lib/", "src/lib/b.ts", "src/a.ts"]);
  assert.deepEqual(buildDiffFileTreeRows([
    { path: "src/a.ts", status: "M", staged: false },
    { path: "src/lib/b.ts", status: "?", staged: false },
  ], new Set(["src/"])).map(row => row.path), ["src/"]);
});

test("diffStats totals bounded per-file line stats", () => {
  assert.deepEqual(diffStats([{ additions: 2, deletions: 1 }, { additions: 4, deletions: 3 }]), { additions: 6, deletions: 4 });
});

