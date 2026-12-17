import test from "node:test";
import assert from "node:assert/strict";
import { FileTree } from "@pierre/trees";
import { getSingularPatch, getSharedHighlighter } from "@pierre/diffs";
import { activeTab, initial, reduce, inGroup } from "../apps/web/src/jance/tabs.ts";
import { READABLE_LIGHT_THEME_NAME } from "../apps/web/src/lib/readableSyntaxTheme.ts";
import { T3_PIERRE_ICONS } from "../apps/web/src/pierre-icons.ts";
import { affects, all, directories, Updates } from "../apps/web/src/jance/updates.ts";
import { remember, restore } from "../apps/web/src/jance/session.ts";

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
    const view = {session, width:225, sidebar:false};
    remember(project.root, view);
    assert.deepEqual(restore(project),view);
    assert.equal(restore({...project,root:"/b/demo"}).session.tabs.length,0);
    const key = [...data.keys()][0];
    const { page:left } = session.tabs[0], { page:right } = session.tabs[1];
    data.set(key, JSON.stringify({ ...view, session: { tabs:[{ kind:"file",left,right,id:1,ratio:33 }],
      nextId:2, recent:[1], closed:[] } }));
    const upgraded = restore(project).session;
    assert.equal(activeTab(upgraded, 0)?.page.position.top, 672);
    assert.equal(activeTab(upgraded, 1)?.page.path, "README.md");
    assert.equal(upgraded.ratio, 33);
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
