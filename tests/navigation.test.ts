import test from "node:test";
import assert from "node:assert/strict";

import { isDocumentKind, previewKind } from "../apps/web/src/jance/core/fileKind.ts";
import { directories } from "../apps/web/src/jance/core/updates.ts";
import { fileBreadcrumbChildren, fileBreadcrumbParent, treeMatches, workspaceBreadcrumbs } from "../apps/web/src/jance/explorer/filePath.ts";
import { looksLikePath } from "../apps/web/src/jance/core/tabs.ts";

test("tree search includes loaded ignored paths, deduplicates and bounds results", () => {
  const hits = ["src/nested/name.txt", "src/name/"].map(path => ({ path, text:"", line:null }));
  const disk = { hits, truncated:false };
  assert.deepEqual(treeMatches(["src/name/", "dist/name.txt"], disk), {
    paths:["src/nested/name.txt", "src/name/", "dist/name.txt"], truncated:false,
  });
  const loaded = Array.from({ length:200 }, (_, i) => `name-${i}`);
  assert.equal(treeMatches(loaded).truncated, false);
  assert.equal(treeMatches(loaded, disk).paths.length, 200);
  assert.equal(treeMatches(loaded, disk).truncated, true);
  assert.equal(treeMatches([], { hits, truncated:true }).truncated, true);
});

test("a path changing kind during search cannot collide in the Pierre model", () => {
  const hits = ["a/x", "b", "c/"].map(path => ({ path, text:"", line:null }));
  assert.deepEqual(treeMatches(["a", "b/", "b/x/y", "c"], { hits, truncated:false }).paths, ["a/x","b","c/"]);
});

test("only project breadcrumbs become navigation targets", () => {
  const crumbs = workspaceBreadcrumbs("/Users/demo/project", "src/文 件.ts", false);
  assert.deepEqual(crumbs.map(c => c.relative), [null, null, "", "src", "src/文 件.ts"]);
  assert.equal(crumbs.at(-1)?.path, "/Users/demo/project/src/文 件.ts");
  assert.deepEqual(workspaceBreadcrumbs("/", "demo", false).map(c => c.label), ["/", "demo"]);
  assert.equal(workspaceBreadcrumbs("/Users/demo", "", false).at(-1)?.path, "/Users/demo");
  assert.ok(workspaceBreadcrumbs("/Users/demo", "/tmp/drop.txt", false).every(c => c.relative === null));
  assert.ok(workspaceBreadcrumbs("/tmp/one.txt", "one.txt", true).every(c => c.relative === null));
});

test("drive and UNC paths display native separators but keep relative keys", () => {
  const win = workspaceBreadcrumbs("C:\\code\\demo", "src/main.rs", false);
  assert.equal(win[0].path, "C:\\");
  assert.equal(win.at(-1)?.path, "C:\\code\\demo\\src\\main.rs");
  assert.equal(win.at(-1)?.relative, "src/main.rs");
  const unc = workspaceBreadcrumbs("\\\\host\\share", "src/main.rs", false);
  assert.deepEqual(unc.map(c => c.relative), [null, "", "src", "src/main.rs"]);
  assert.equal(unc.at(-1)?.path, "\\\\host\\share\\src\\main.rs");
  assert.equal(workspaceBreadcrumbs("/repo", "a\\b.ts", false).at(-1)?.label, "a\\b.ts");
});

test("directory menus list only direct children with folders first in natural order", () => {
  const items = fileBreadcrumbChildren([
    { path: "src/a10", kind: "file" }, { path: "src/a2", kind: "file" },
    { path: "src/z", kind: "directory" }, { path: "src/z/inner", kind: "file" },
    { path: "src-other/a", kind: "file" },
  ], "src");
  assert.deepEqual(items.map(item => item.label), ["z", "a2", "a10"]);
  assert.equal(fileBreadcrumbParent("src/z"), "src");
  assert.equal(fileBreadcrumbParent("src"), "");
  assert.equal(fileBreadcrumbParent(""), null);
});

test("a scoped tree refreshes the right subtree and ignores siblings", () => {
  const changed = (path: string) => directories({ paths:[path], git:false, full:false }, ["lib/"], "src/");
  assert.deepEqual(changed("src/a.ts"), [""]);
  assert.deepEqual(changed("src/lib/file.ts"), ["lib/"]);
  assert.deepEqual(changed("src"), ["", "lib/"]);
  assert.deepEqual(changed("src2/a.ts"), []);
});

test("only PDF and supported Open XML documents use native readers", () => {
  for (const name of ["pdf", "docx", "xlsx", "pptx"]) {
    const kind = previewKind("稿件/简策." + name.toUpperCase());
    assert.equal(kind, name);
    assert.ok(isDocumentKind(kind));
  }
  for (const name of ["docx", "a.doc", "a.xls", "a.ppt", "pdf.txt", "a.pdf/name", "a.docm"]) {
    assert.ok(!isDocumentKind(previewKind(name)));
  }
});

test("looksLikePath matches host paths, home paths, quoted paths and file URLs only", () => {
  for (const sample of ["/etc/hosts", "  \"/tmp/my file.md\" ", "'~/notes/a.md'", "~", "file:///tmp/a.md", "C:\\code\\a.ts", "\\\\host\\share\\a.txt"]) {
    assert.ok(looksLikePath(sample), sample);
  }
  for (const sample of ["", "README.md", "src/main.rs", "app", "notes/todo", "~demo/file.txt"]) {
    assert.ok(!looksLikePath(sample), sample);
  }
});
