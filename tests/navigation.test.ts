import test from "node:test";
import assert from "node:assert/strict";
import { activeTab, initial, reduce } from "../apps/web/src/jance/tabs.ts";
import { isDocumentKind, previewKind } from "../apps/web/src/components/files/filePreviewMode.ts";
import { directories } from "../apps/web/src/jance/updates.ts";
import { fileBreadcrumbChildren, fileBreadcrumbParent, workspaceBreadcrumbs } from "../apps/web/src/components/files/filePath.ts";

test("only project breadcrumbs become navigation targets", () => {
  const crumbs = workspaceBreadcrumbs("/Users/hugh/demo", "src/文 件.ts", false);
  assert.deepEqual(crumbs.map(c => c.relative), [null, null, "", "src", "src/文 件.ts"]);
  assert.equal(crumbs.at(-1)?.path, "/Users/hugh/demo/src/文 件.ts");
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

test("folder tabs deduplicate per group and survive previews and reopening", () => {
  let state = reduce(initial, { type:"open", path:"README.md" });
  const root = { type:"open", path:"", folder:true, destination:{ group:1 } } as const;
  state = reduce(reduce(state, root), root);
  assert.equal(state.tabs.length, 2);
  state = reduce(state, { type:"open", path:"src/file.ts", preview:true });
  state = reduce(state, { type:"open", path:"src/other.ts", preview:true });
  assert.equal(state.tabs.length, 3);
  state = reduce(reduce(state, { type:"close", id:2 }), { type:"restore" });
  assert.equal(activeTab(state, 0)?.page.path, "README.md");
  assert.equal(activeTab(state, 1)?.kind, "folder");
  state = reduce(state, { type:"split", id:2 });
  assert.equal(activeTab(state, 0)?.kind, "folder");
  assert.equal(reduce(state, { type:"merge" }).tabs.filter(t => t.kind === "folder").length, 1);
});

test("a scoped tree refreshes the right subtree and ignores siblings", () => {
  const changed = (path: string) => directories({ paths:[path], git:false, full:false }, ["lib/"], "src/");
  assert.deepEqual(changed("src/a.ts"), [""]);
  assert.deepEqual(changed("src/lib/file.ts"), ["lib/"]);
  assert.deepEqual(changed("src"), ["", "lib/"]);
  assert.deepEqual(changed("src2/a.ts"), []);
});

test("folder navigation stays in its own tab and respects pinned folders", () => {
  let state = reduce(initial, { type:"open", path:"a.pdf" });
  state = reduce(state, { type:"open", path:"", folder:true, destination:{ group:1 } });
  const id = activeTab(state)!.id;
  state = reduce(state, { type:"navigate", id, path:"src" });
  assert.equal(state.tabs.length, 2);
  assert.equal(activeTab(state, 0)?.page.path, "a.pdf");
  assert.equal(activeTab(state, 1)?.id, id);
  assert.equal(activeTab(state, 1)?.page.path, "src");
  state = reduce(state, { type:"pin", id });
  assert.equal(reduce(state, { type:"navigate", id, path:"" }), state);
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
