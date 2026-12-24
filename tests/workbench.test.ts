import test from "node:test";
import assert from "node:assert/strict";
import { FileTree } from "@pierre/trees";
import { getSingularPatch, getSharedHighlighter } from "@pierre/diffs";
import { activeTab, initial, reduce, inGroup, stripTabs } from "../apps/web/src/jance/core/tabs.ts";
import { READABLE_LIGHT_THEME_NAME } from "../apps/web/src/lib/readableSyntaxTheme.ts";
import { T3_PIERRE_ICONS } from "../apps/web/src/pierre-icons.ts";
import { affects, all, directories, Updates } from "../apps/web/src/jance/core/updates.ts";
import { remember, restore } from "../apps/web/src/jance/core/session.ts";
import { addExternalTab, reduceWorkspace, routeExternalOpen, windowDocuments, withWindowDocuments, type WindowModel } from "../apps/web/src/jance/core/workspace.ts";

test("renames migrate both panes and closed history without changing tab identity or external paths", () => {
  let state = reduce(initial, { type:"open", path:"src/a", line:7 });
  state = reduce(state, { type:"pin", id:1 });
  state = reduce(state, { type:"split", id:1 });
  state = reduce(state, { type:"renamePath", oldPath:"src/a", newPath:"src/b", isDir:false });
  assert.deepEqual(state.tabs.map(tab => tab.page.path), ["src/b","src/b"]);
  state = reduce(state, { type:"open", path:"src/nested/c", staged:true, scope:{ kind:"branch", reference:"main" } });
  state = reduce(state, { type:"close", id:3 });
  state = reduce(state, { type:"open", path:"/src/b" });
  state = reduce(state, { type:"open", path:"src2/d" });
  state = reduce(state, { type:"open", path:"src/e", preview:true });
  const next = reduce(state, { type:"renamePath", oldPath:"src", newPath:"lib", isDir:true });
  assert.deepEqual(next.tabs.map(t => t.page.path), ["lib/b","lib/b","/src/b","src2/d","lib/e"]);
  assert.equal(next.closed[0].page.path, "lib/nested/c");
  assert.deepEqual(reduce(next, { type:"renamePath", oldPath:"lib", newPath:"src", isDir:true }), state);
  assert.equal(activeTab(reduce(next, { type:"restore" })).page.path, "lib/nested/c");
});

test("removing a path follows pane MRU and purges worktree history but keeps comparisons and external tabs", () => {
  let state = reduce(initial, { type:"open", path:"keep" });
  state = reduce(state, { type:"open", path:"src/a" });
  state = reduce(state, { type:"open", path:"src/a", staged:false });
  state = reduce(state, { type:"close", id:3 });
  state = reduce(state, { type:"open", path:"src/b", staged:true, destination:{ group:1 } });
  state = reduce(state, { type:"focus", id:2 });
  state = reduce(state, { type:"removePath", path:"src/a", isDir:false });
  assert.equal(activeTab(state).id, 1);
  assert.deepEqual(state.closed, []);
  assert.deepEqual(state.recent, [1,4]);
  state = reduce(state, { type:"open", path:"src/b", staged:false, scope:{ kind:"commit", reference:"HEAD" } });
  state = reduce(state, { type:"open", path:"/src/b" });
  state = reduce(state, { type:"open", path:"src2/b" });
  state = reduce(state, { type:"open", path:"src/sub/c" });
  state = reduce(state, { type:"close", id:8 });
  state = reduce(state, { type:"open", path:"src/note" });
  state = reduce(state, { type:"removePath", path:"src", isDir:true });
  assert.deepEqual(state.tabs.map(t => t.page.path), ["keep","src/b","/src/b","src2/b"]);
  assert.deepEqual(state.closed, []);
  assert.equal(activeTab(state).page.path, "src2/b");
  assert.equal(inGroup(state, 1).length, 0);
});

test("review is a non-closable first tab only in Git panes, including split and merge", () => {
  let state = reduce(initial, { type:"open", path:"main.rs" });
  state = reduce(state, { type:"pin", id:1 });
  assert.deepEqual(stripTabs(state,0,false).map(t => t.kind), ["file"]);
  assert.deepEqual(stripTabs(state,0,true).map(t => t.kind), ["review","file"]);
  assert.equal(activeTab(state).kind,"file");
  state = reduce(state, { type:"review", group:0 });
  const review = activeTab(state);
  assert.equal(review.kind,"review");
  assert.equal(reduce(state, { type:"close", id:review.id }),state);
  assert.equal(reduce(state, { type:"review", group:0 }),state);
  state = reduce(state, { type:"toggle" });
  state = reduce(state, { type:"open", path:"main.rs", staged:true, destination:{group:1} });
  assert.equal(activeTab(state,0).kind,"review");
  assert.equal(activeTab(state,1).kind,"diff");
  state = reduce(state, { type:"closeAll", id:activeTab(state,1).id });
  assert.equal(activeTab(state,1).kind,"review");
  assert.equal(state.closed.length,1);
  state = reduce(state, { type:"merge" });
  assert.equal(state.tabs.filter(tab => tab.kind === "review").length,1);
  // Exiting review returns to the remaining file without adding to closed history, keeping review in stripTabs.
  const exited = reduce(state, { type:"exitReview", group:0 });
  assert.equal(activeTab(exited)?.page.path, "main.rs");
  assert.equal(exited.closed.length, state.closed.length);
  assert.deepEqual(stripTabs(exited,0,true).map(t => t.kind), ["review","file"]);
  // Exiting review when it is the only open tab returns cleanly to the empty folder view.
  const reviewOnly = reduce(initial, { type:"review", group:0 });
  assert.equal(activeTab(reduce(reviewOnly, { type:"exitReview", group:0 })), undefined);
  state = reduce(state, { type:"removeReviews" });
  assert.equal(activeTab(state)?.page.path,"main.rs");
});

test("external documents survive folder switches without leaking folder tabs or reviving closed documents", () => {
  const project = { id:1, name:"one", root:"/one", file:false, vscode:false, updates:new Updates(), openExtensions:[] };
  let one = reduce(initial, { type:"open", path:"one.rs" });
  one = reduce(one, { type:"open", path:"/tmp/note.md" });
  const doc = activeTab(one);
  doc.page.position.top = 321;
  let two = reduce(initial, { type:"open", path:"two.ts" });
  two = reduce(two, { type:"open", path:"other.ts" });
  const second = { ...project, id:2, root:"/two" };
  two = withWindowDocuments(two, windowDocuments(project, one), second);
  assert.deepEqual(two.tabs.map(tab => tab.page.path), ["two.ts","other.ts","/tmp/note.md"]);
  assert.equal(activeTab(two).page.path, "other.ts");
  assert.equal(new Set(two.tabs.map(tab => tab.id)).size,3);
  const shared = two.tabs.at(-1)!;
  assert.equal(shared.page.position.top,321);
  shared.page.position.top = 654;
  one = withWindowDocuments(one, windowDocuments(second, two), project);
  assert.equal(activeTab(one).page.position.top,654);
  two = reduce(two, { type:"close", id:shared.id });
  one = withWindowDocuments(one, windowDocuments(second, two), project);
  assert.deepEqual(one.tabs.map(tab => tab.page.path),["one.rs"]);
});

test("a standalone document adopts its real path when a folder joins its window", () => {
  const project = { id:1, name:"note.md", root:"/tmp/note.md", file:true, vscode:false, updates:new Updates(), openExtensions:[] };
  const single = reduce(initial, { type:"open", path:project.name });
  const session = withWindowDocuments(initial,windowDocuments(project,single), { ...project, root:"/work", file:false });
  assert.equal(activeTab(session).page.path,project.root);
  assert.equal(activeTab(single).page.path,project.name);
});

test("a standalone file and its folder tab coalesce per pane without merging a Git diff", () => {
  const project = { id:1, name:"repo", root:"/repo", file:false, vscode:false, updates:new Updates(), openExtensions:[] };
  const doc = reduce(initial, { type:"open", path:"/repo/notes/例.md" }).tabs[0];
  doc.page.position.top = 123;
  const path = "notes/例.md";
  let folder = reduce(initial, { type:"open", path, staged:false });
  folder = reduce(folder, { type:"open", path });
  folder = reduce(folder, { type:"pin", id:2 });
  folder = withWindowDocuments(folder, [doc], project);
  assert.equal(folder.tabs.length, 2);
  assert.equal(activeTab(folder).id, 2);
  assert.equal(activeTab(folder).page.position.top, 123);
  assert.ok(activeTab(folder).pinned);
  folder = reduceWorkspace(folder, { type:"open", path, preview:true }, project);
  assert.equal(folder.tabs.length, 2);
  folder = reduceWorkspace(folder, { type:"open", path, destination:{ group:1 } }, project);
  assert.equal(folder.tabs.length, 3);
  assert.equal(activeTab(folder).page.path, doc.page.path);
  folder = reduceWorkspace(folder, { type:"open", path, staged:false, destination:{ group:0 } }, project);
  assert.equal(activeTab(folder).kind, "diff");
  assert.equal(folder.tabs.length, 3);
});

test("external OS opens route into an existing workspace or standalone document window", () => {
  const project = { id:1, name:"repo", root:"/work/repo", file:false, vscode:false, updates:new Updates(), openExtensions:[] };
  const windows: WindowModel[] = [
    { workspaces:[project], activeWorkspaceId:1, externalTabs:[] },
    { workspaces:[], externalTabs:[{ id:"external:/tmp/a", path:"/tmp/a" }] },
  ];
  assert.equal(routeExternalOpen("/work/repo/src/main.ts", windows, 0).kind, "workspace");
  assert.equal(routeExternalOpen("/work/repo/src/main.ts", windows, 0, "newWindow").kind, "newWindow");
  assert.equal(routeExternalOpen("/work/repo/src/main.ts", windows, 0, "activeWindow").kind, "document");
  assert.equal(routeExternalOpen("/tmp/new.txt", windows, 0).kind, "document");
  assert.equal(routeExternalOpen("/tmp/new.txt", windows, 0, "newWindow").kind, "newWindow");
  const added = addExternalTab(windows[0], "/tmp/new.txt");
  assert.equal(added.externalTabs.length, 1);
  assert.equal(addExternalTab(added, "/tmp/new.txt").externalTabs.length, 1);
});

test("pinning keeps previews, restricts reordering and protects against bulk close", () => {
  let state = reduce(initial, { type: "open", path: "one" });
  state = reduce(state, { type: "open", path: "two", preview:true });
  state = reduce(state, { type: "pin", id: 2 });
  state = reduce(state, { type: "open", path: "three", preview:true });
  assert.deepEqual(state.tabs.map(tab => tab.id), [2,1,3]);
  assert.deepEqual(reduce(state, { type: "move", id:1, destination:{ group:0, before:2 } }).tabs.map(tab => tab.id), [2,1,3]);
  state = reduce(state, { type:"move", id:1, destination:{ group:0 } });
  assert.deepEqual(state.tabs.map(tab => tab.id), [2,3,1]);
  state = reduce(state, { type:"others", id:1 });
  assert.deepEqual(state.tabs.map(tab => tab.id), [2,1]);
  state = reduce(state, { type:"closeAll", id:1 });
  assert.deepEqual(state.tabs.map(tab => tab.id), [2]);
});

test("commit, branch and unstaged diffs keep independent tab identities", () => {
  let state = reduce(initial, { type:"open", path:"file", staged:false });
  for (const kind of ["commit","branch","commit"] as const) {
    state = reduce(state, {type:"open", path:"file", staged:false, scope:{ kind, reference:"a".repeat(40) }});
  }
  assert.equal(state.tabs.length, 3);
  state = reduce(state, { type:"close", id:2 });
  assert.equal(activeTab(reduce(state,{type:"restore"}))?.id,2);
});

test("session writes deduplicate per root, retry failures and see in-place scroll updates", () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let writes = 0;
  Object.defineProperty(globalThis, "localStorage", { configurable:true, value:{
    setItem() { if (++writes === 1) throw new Error("full"); },
  } });
  try {
    const session = reduce(initial, { type:"open", path:"code.ts" });
    const view = { session, sidebar:true };
    remember("/one", view);
    remember("/one", view);
    remember("/two", view);
    remember("/one", view);
    assert.equal(writes, 3);
    session.tabs[0].page.position.top = 420;
    remember("/one", view);
    remember("/one", view);
    assert.equal(writes, 4);
  } finally {
    if (old) Object.defineProperty(globalThis, "localStorage", old);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("saved views restore splits, pins and positions by workspace, not by project name", () => {
  const data = new Map<string,string>();
  const old = Object.getOwnPropertyDescriptor(globalThis,"localStorage");
  Object.defineProperty(globalThis,"localStorage",{configurable:true, value:{
    getItem:(key:string)=>data.get(key), setItem:(key:string,value:string)=>data.set(key,value),
  }});
  try {
    const project = { name:"demo", id:1, root:"/a/demo", file:false, vscode:false, updates:new Updates(), openExtensions:[] };
    let session = reduce(initial, { type:"open", path:"main.ts" });
    session = reduce(session, { type:"pin", id:1 });
    session = reduce(session, { type:"open", path:"README.md", destination:{ group:1 } });
    session.tabs[0].page.position.top = 672;
    const view = {session, sidebar:false};
    remember(project.root, view);
    assert.deepEqual(restore(project),view);
    assert.equal(restore({...project,root:"/b/demo"}).session.tabs.length,0);
    const key = [...data.keys()][0];
    assert.equal(key, "jance.view.2:/a/demo");
    remember("\\\\?\\c:\\demo", view);
    assert.deepEqual(restore({...project, root:"C:\\demo"}), view);
    remember("\\\\?\\UNC\\server\\share", view);
    assert.deepEqual(restore({...project, root:"\\\\server\\share"}), view);
    assert.equal(restore({...project, root:"C:\\Demo"}).session.tabs.length, 0);
    // Legacy persisted snapshots containing width still restore cleanly.
    data.set(key, JSON.stringify({ ...view, width:225 }));
    assert.deepEqual(restore(project), view);
    const { page:left } = session.tabs[0], { page:right } = session.tabs[1];
    data.set(key, JSON.stringify({ ...view, session: { tabs:[{ kind:"file",left,right,id:1,ratio:33 }],
      nextId:2, recent:[1], closed:[] } }));
    const upgraded = restore(project).session;
    assert.equal(activeTab(upgraded, 0)?.page.position.top, 672);
    assert.equal(activeTab(upgraded, 1)?.page.path, "README.md");
    assert.equal(upgraded.ratio, 33);
    const folder = { kind:"folder", page:{path:"",position:{top:0,pages:[0]}}, id:3, group:0 };
    data.set(key, JSON.stringify({ ...view, session:{ ...session, tabs:[...session.tabs, folder], nextId:4, recent:[3,2,1] } }));
    assert.deepEqual(restore(project).session.tabs, session.tabs);
    assert.deepEqual(restore(project).session.recent, [2,1]);
    data.set(key, JSON.stringify({ ...view, session:{ ...session, tabs:[folder,session.tabs[1]], recent:[3,2] } }));
    assert.equal(activeTab(restore(project).session,0)?.page.path,"README.md");
    data.set(key, JSON.stringify({ ...view, session:{ ...session, tabs:[folder], recent:[3] } }));
    assert.equal(restore(project).session.tabs.length,0);
    assert.ok(restore(project).sidebar);
    const external = reduce(session, {type:"open", path:"/tmp/single.txt"});
    remember(project.root, { ...view, session:external });
    assert.equal(restore(project).session.tabs.length,2);
    assert.ok(!data.get(key)?.includes("single.txt"));
    data.set(key,"{");
    assert.equal(restore(project).session.tabs.length,0);
  } finally {
    if (old) Object.defineProperty(globalThis,"localStorage",old);
    else Reflect.deleteProperty(globalThis,"localStorage");
  }
});

test("file changes invalidate only related panes and loaded directories", () => {
  const batch = { paths: ["src/a.ts", "old"], full: false, git: false };
  assert.deepEqual(directories(batch, ["src/", "src/lib/", "old/nested/", "other/"]), ["", "src/", "old/nested/"]);
  assert.ok(affects(batch, "old/sub/a.ts"));
  assert.ok(affects(batch, "src/a.ts", false));
  assert.ok(!affects(batch, "src/a.ts", true));
  assert.ok(!affects(batch, "src/b.ts"));
  assert.ok(!affects(batch, "older/a"));
});

test("index changes refresh both kinds of diff without reloading the file viewer", () => {
  const batch = { paths: [], full: false, git: true };
  assert.deepEqual(directories(batch, ["src/"]), []);
  assert.ok(affects(batch, "app.ts", false) && affects(batch, "app.ts", true));
  assert.ok(!affects(batch, "app.ts"));
  const updates = new Updates();
  const received: unknown[] = [];
  const stop = updates.subscribe(value => received.push(value));
  updates.publish(batch);
  updates.refresh();
  stop();
  updates.publish(batch);
  assert.deepEqual(received, [batch, all]);
});

test("preview is replaceable, kept files and partial staging have independent identities", () => {
  let session = reduce(initial, { type: "open", path: "a", preview: true });
  session = reduce(session, { type: "open", path: "b", preview: true });
  assert.equal(session.tabs.length, 1);
  session = reduce(session, { type: "open", path: "b" });
  session = reduce(session, { type: "open", path: "a", preview: true });
  for (const staged of [false, true, false]) {
    session = reduce(session, { type: "open", path: "a", staged });
  }
  assert.equal(session.tabs.length, 4);
  assert.equal(activeTab(session)?.kind, "diff");
  assert.equal(activeTab(reduce(session, { type: "toggle" }), 1)?.kind, "diff");
});

test("switching files and closing diffs affects only the targeted group", () => {
  let state = reduce(initial, {type:"open", path:"a", preview:true});
  state = reduce(state, {type:"toggle"});
  state = reduce(state, {type:"resize", ratio:35});
  const left = activeTab(state,0)!, right = activeTab(state,1)!;
  assert.notEqual(left.page.position, right.page.position);
  left.page.position.top = 80;
  right.page.position.top = 550;
  state = reduce(state, {type:"open", path:"b", preview:true});
  state = reduce(state, {type:"open", path:"c", preview:true});
  assert.equal(activeTab(state,0),left);
  assert.equal(activeTab(state,1)?.page.path,"c");
  assert.equal(inGroup(state,1).length,2);
  state = reduce(state, {type:"open", path:"a", staged:true});
  state = reduce(state, {type:"focus", id:left.id});
  state = reduce(state, {type:"close", id:activeTab(state,1)!.id});
  assert.equal(activeTab(state),left);
  assert.equal(activeTab(state,1)?.page.path,"c");
  state = reduce(state, {type:"restore"});
  assert.equal(activeTab(state)?.kind,"diff");
  assert.equal(activeTab(state)?.group,1);
  state = reduce(state, {type:"focus",id:right.id});
  assert.equal(activeTab(state)?.page.position.top,550);
  assert.equal(activeTab(state,0)?.page.position.top,80);
  assert.equal(state.ratio,35);
});

test("edge drops, group moves, swap, merge and bulk close retain the right documents", () => {
  let state = reduce(initial, {type:"open",path:"a"});
  state = reduce(state, {type:"open",path:"b", destination:{group:0,edge:"left"}});
  assert.equal(activeTab(state,0)?.page.path,"b");
  assert.equal(activeTab(state,1)?.page.path,"a");
  state = reduce(state, {type:"open",path:"c"});
  state = reduce(state, {type:"open",path:"d"});
  state = reduce(state, {type:"closeRight",id:3});
  assert.equal(activeTab(state,0)?.page.path,"c");
  state = reduce(state, {type:"move", id:2, destination:{group:1,before:1}});
  assert.deepEqual(inGroup(state,1).map(t=>t.page.path),["b","a"]);
  state = reduce(state, {type:"swap"});
  assert.equal(activeTab(state,0)?.page.path,"b");
  assert.equal(activeTab(state,1)?.page.path,"c");
  state = reduce(state, {type:"pin",id:2});
  state = reduce(state, {type:"split",id:2});
  state = reduce(state, {type:"merge"});
  assert.equal(inGroup(state,1).length,0);
  assert.equal(state.tabs.length,3);
  assert.equal(activeTab(state)?.pinned,true);
  assert.equal(activeTab(state)?.page.path,"b");
});

test("closing or moving the final tab in one group collapses it without closing the other group", () => {
  let state = reduce(initial, {type:"open", path:"one"});
  state = reduce(state, {type:"open",path:"two",destination:{group:1}});
  const collapsed = reduce(state, {type:"close",id:1});
  assert.equal(activeTab(collapsed,0)?.page.path,"two");
  assert.equal(activeTab(collapsed,1),undefined);
  const moved = reduce(state, {type:"move",id:1,destination:{group:1}});
  assert.equal(activeTab(moved,0)?.page.path,"one");
  assert.equal(inGroup(moved,0).length,2);
});

test("restoring an already open file or diff keeps its latest reading position", () => {
  for (const staged of [undefined, false, true]) {
    const open = { type: "open", path: "a", staged, preview: true } as const;
    let state = reduce(initial, open);
    state = reduce(state, { type: "close", id: state.recent[0] });
    state = reduce(state, open);
    activeTab(state)!.page.position.top = 123;
    state = reduce(state, { type: "restore" });
    assert.equal(state.tabs.length, 1);
    assert.equal(state.closed.length, 0);
    const restored = activeTab(state)!;
    assert.equal(restored.page.position.top, 123);
    if (restored.kind === "file") assert.equal(restored.preview, false);
  }
});

test("a nested directory lists each row once, including after refresh", async () => {
  const tree = new FileTree({ paths: [], initialExpansion: "closed", density: "compact",
    flattenEmptyDirectories: true, icons: T3_PIERRE_ICONS });
  const root = { paths: ["src/", "README.md"], unloadedDirectories: ["src/"] };
  const children = { paths: ["src/dir/", "src/main.ts"], unloadedDirectories: ["src/dir/"] };
  const loader = tree.loadOnExpand(async path => path === "src/" ? children : { paths: ["src/dir/test"] });
  try {
    tree.replaceChildren(null, root);
    for (const path of ["src/", "src/dir/"]) {
      tree.getItem(path).expand();
      await new Promise(resolve => setImmediate(resolve));
    }
    tree.replaceChildren(null, root);
    tree.replaceChildren("src/", children);
    assert.deepEqual(tree.getVisibleRows(0, tree.getVisibleCount()).map(row => row.path),
      ["src/", "src/dir/", "src/dir/test", "src/main.ts", "README.md"]);
  } finally {
    loader.dispose();
    tree.cleanUp();
  }
});

test("the upstream syntax theme loads with the bundled Pierre engine", async () => {
  const highlighter = await getSharedHighlighter({
    themes: [READABLE_LIGHT_THEME_NAME, "pierre-dark"], langs: ["typescript", "json", "yaml"],
    preferredHighlighter: "highlights",
  });
  assert.ok(highlighter);
  const diff = getSingularPatch("diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-old\n+new\n");
  assert.equal(diff.name, "x.ts");
  assert.equal(diff.hunks.length, 1);
});
