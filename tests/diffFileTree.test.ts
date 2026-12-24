import test from "node:test";
import assert from "node:assert/strict";
import { buildDiffFileTreeRows, canOpenDiff, diffItemId, diffStats, reviewChanges } from "../apps/web/src/jance/git/diffFileTree.logic.ts";
import { groupChanges, hidesCommitTargets } from "../apps/web/src/jance/git/gitActions.logic.ts";

test("both review menus can open untracked text patches, not conflicts or unsupported files", () => {
  const file = { path:"new.txt", status:"?", staged:false, additions:1, deletions:0, patch:"+new", error:null };
  assert.equal(canOpenDiff({ path:file.path, status:"?", staged:false }), true);
  assert.equal(canOpenDiff(file), true);
  assert.equal(canOpenDiff({ ...file, status:"U" }), false);
  assert.equal(canOpenDiff({ ...file, patch:null }), false);
  assert.equal(canOpenDiff({ ...file, patch:null, error:"binary" }), false);
});

test("the review tree, patches and bulk actions agree on visible paths and index scope", () => {
  const files = ["src/a.ts","a.test.ts","TEST/file.ts","src/__tests__/a.ts","tests/b.rs","a.spec.tsx"]
    .flatMap(path => [true,false].map(staged => ({ path, staged, status:"M" })));
  const patches = files.map(file => ({ ...file, patch:"+line", error:null, additions:1, deletions:0 }));
  assert.equal(reviewChanges(files, "all", false), files);
  const visible = reviewChanges(files, "all", true);
  assert.deepEqual(buildDiffFileTreeRows(visible).map(row => row.path), ["src/", "src/a.ts"]);
  const groups = groupChanges(visible);
  assert.deepEqual(groups.staged, [files[0]]);
  assert.deepEqual(groups.unstaged, [files[1]]);
  for (const scope of ["staged", "unstaged"] as const) {
    assert.deepEqual(reviewChanges(patches, scope, true).map(diffItemId), groups[scope].map(diffItemId));
  }
  assert.deepEqual(reviewChanges(files, { kind:"commit", reference:"HEAD" }, true), visible);
  assert.deepEqual(reviewChanges(files.slice(2), "all", true), []);
});

test("a filter cannot silently include hidden targets in a commit or auto-stage", () => {
  const test = { path:"a.test.ts", staged:true, status:"M" };
  const src = { path:"a.ts", staged:false, status:"M" };
  const hidden = (files:typeof src[]) => hidesCommitTargets(groupChanges(files), groupChanges(reviewChanges(files, "all", true)));
  assert.ok(hidden([test, src]));
  assert.ok(hidden([{ ...test, staged:false }, src]));
  assert.ok(!hidden([{ ...test, staged:false }, { ...src, staged:true }]));
  assert.ok(!hidden([src]));
  assert.ok(hidesCommitTargets(groupChanges([test, src]), groupChanges([src])));
});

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

