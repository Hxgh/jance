import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { absolutePath, type Preview, type Project } from "../apps/web/src/jance/core/bridge.ts";
import {
  applyDiskUpdate, beginComposition, discardDraft, getDirtyKeys, getDraft, hasOtherOpenTab, planProjectClose,
  openDraft, revertDraft, saveAllDrafts, saveDraft, updateDraft,
  dirtyKeysUnderPath, discardDraftsUnderPath, renameDraftPaths,
} from "../apps/web/src/jance/core/drafts.ts";
import { Updates } from "../apps/web/src/jance/core/updates.ts";
import { initial, reduce } from "../apps/web/src/jance/core/tabs.ts";

function disk(text: string, revision: string): Preview {
  return { text, revision, encoding:"utf-8", eol:"lf", size:text.length, plain:false,
    readonly:false, editable:true, nextOffset:null };
}

function fixture(t: TestContext) {
  const project: Project = { id:1, name:"test", root:"/tmp/drafts", file:false,
    vscode:false, updates:new Updates(), openExtensions:[] };
  const path = "a.md";
  const key = absolutePath(project, path);
  Object.defineProperty(globalThis, "window", { value:{}, configurable:true });
  t.after(() => {
    clearMocks();
    Reflect.deleteProperty(globalThis, "window");
    discardDraft(key);
  });
  openDraft(project, path, disk("base", "1"));
  return { project, path, key, draft: () => getDraft(key)! };
}

test("rename keeps dirty text and saves only to the new path", async t => {
  const { project, key } = fixture(t);
  const next = absolutePath(project, "b.md");
  t.after(() => discardDraft(next));
  updateDraft(key, "mine");
  renameDraftPaths(project, "a.md", "b.md", false);
  assert.equal(getDraft(key), undefined);
  assert.equal(getDraft(next)?.name, "b.md");
  assert.equal(getDraft(next)?.text, "mine");
  assert.deepEqual(getDirtyKeys(), [next]);
  assert.deepEqual(dirtyKeysUnderPath(project, "b.md", false), [next]);
  mockIPC((command, args) => {
    assert.deepEqual([command, args?.path, args?.text], ["write_file", "b.md", "mine"]);
    return disk("mine", "2");
  });
  assert.ok(await saveDraft(next));
  assert.deepEqual(getDirtyKeys(), []);
});

test("folder migration follows pending saves and IME, isolating sibling prefixes and other projects", async t => {
  const { project } = fixture(t);
  const other = { ...project, id:2, root:"/tmp/other" };
  const add = (path: string, owner = project) => {
    const key = absolutePath(owner, path);
    openDraft(owner, path, disk("base", "1"));
    t.after(() => discardDraft(key));
    return key;
  };
  const first = add("src/a"), nested = add("src/sub/b"), clean = add("src/c");
  const sibling = add("src2/d"), outside = add("src/a", other);
  const next = absolutePath(project, "lib/a");
  const finish = beginComposition(clean);
  applyDiskUpdate(clean, disk("updated", "2"));
  for (const key of [first, nested, sibling, outside]) updateDraft(key, "edited");
  assert.deepEqual(dirtyKeysUnderPath(project, "src", true), [first, nested]);
  assert.deepEqual(dirtyKeysUnderPath(project, "src", false), []);
  const calls: unknown[] = [];
  mockIPC((_, args) => {
    calls.push(args?.path);
    return disk(String(args?.text), String(calls.length + 1));
  });
  const saving = saveDraft(first);
  renameDraftPaths(project, "src", "lib", true);
  t.after(() => discardDraftsUnderPath(project, "lib", true));
  finish();
  assert.equal(getDraft(absolutePath(project, "lib/c"))?.text, "updated");
  assert.deepEqual(dirtyKeysUnderPath(project, "lib", true), [next, absolutePath(project, "lib/sub/b")]);
  updateDraft(next, "next");
  assert.equal(saveDraft(next), saving);
  assert.ok(await saving);
  assert.deepEqual(calls, ["src/a", "lib/a"]);
  assert.equal(getDraft(next)?.saving, false);
  discardDraftsUnderPath(project, "lib", true);
  for (const path of ["lib/a","lib/sub/b","lib/c","src/a","src/sub/b","src/c"]) {
    assert.equal(getDraft(absolutePath(project, path)), undefined);
  }
  assert.deepEqual(getDirtyKeys(), [sibling, outside]);
  discardDraftsUnderPath(project, "src2/d", false);
  assert.deepEqual(getDirtyKeys(), [outside]);
});

test("split panes share one draft, including empty text; only file tabs count", t => {
  const { project, path, key, draft } = fixture(t);
  const session = reduce(reduce(initial, { type:"open", path }), { type:"toggle" });
  const [left, right] = session.tabs;
  assert.ok(hasOtherOpenTab(session.tabs, left));
  assert.ok(hasOtherOpenTab([{ ...right, page:{ ...right.page, path:key } }], left, project));
  assert.ok(!hasOtherOpenTab([{ ...right, kind:"diff", staged:false }], left));
  updateDraft(key, "");
  openDraft(project, right.page.path, disk("base", "1"));
  assert.equal(draft().text, "");
  assert.deepEqual(getDirtyKeys(), [key]);
  revertDraft(key);
  assert.equal(draft().text, "base");
  assert.deepEqual(getDirtyKeys(), []);
  discardDraft(key);
  assert.equal(getDraft(key), undefined);
  openDraft(project, path, { ...disk("locked", "2"), readonly:true, editable:false });
  assert.equal(getDraft(key), undefined);
});

test("closing an overlapping folder transfers live drafts to a surviving grant", async t => {
  const { project, key, draft } = fixture(t);
  const parent = { ...project, root:"/tmp", id:2, updates:new Updates() };
  const tab = reduce(initial, { type:"open", path:"drafts/a.md" }).tabs[0];
  updateDraft(key, "中文");
  const close = planProjectClose([parent], () => [tab], []);
  assert.deepEqual(close.keys, []);
  assert.equal(draft().projectId, 1);
  close.transfer();
  assert.equal(draft().projectId, 2);
  assert.equal(draft().text, "中文");
  assert.deepEqual(planProjectClose([project], () => [], []).keys, [key]);
  const shared = reduce(initial, { type:"open", path:key }).tabs;
  const next = planProjectClose([project], () => [], shared);
  assert.deepEqual(next.keys, []);
  next.transfer();
  assert.equal(draft().projectId, 1);
  assert.equal(draft().path, key);
  mockIPC((_, args) => {
    assert.deepEqual([args?.id, args?.path, args?.text], [1, key, "中文"]);
    return disk("中文", "2");
  });
  assert.ok(await saveDraft(key));
});

test("a second window saving during IME composition cannot replace the text underneath the candidate", t => {
  const { key, draft } = fixture(t);
  const cancel = beginComposition(key);
  applyDiskUpdate(key, disk("other", "2"));
  assert.equal(draft().text, "base");
  cancel();
  assert.equal(draft().text, "other");
  const commit = beginComposition(key);
  applyDiskUpdate(key, disk("new", "3"));
  applyDiskUpdate(key, disk("newest", "4"));
  updateDraft(key, "中文other");
  commit();
  assert.equal(draft().text, "中文other");
  assert.equal(draft().baseRevision, "2");
  assert.equal(draft().conflict?.revision, "4");
});

test("reloads clean drafts, suppresses EOL-only changes and protects edits on conflicts", t => {
  const { key, draft } = fixture(t);
  applyDiskUpdate(key, { ...disk("first\r\nsecond\n", "2"), eol:"mixed" });
  updateDraft(key, "first\nsecond\n");
  assert.equal(draft().dirty, false);
  updateDraft(key, "mine");
  applyDiskUpdate(key, disk("old", "2"));
  assert.equal(draft().conflict, undefined);
  applyDiskUpdate(key, disk("theirs", "3"));
  assert.equal(draft().conflict?.revision, "3");
  assert.equal(draft().text, "mine");
  assert.equal(draft().baseRevision, "2");
  revertDraft(key);
  assert.equal(draft().text, "theirs");
  assert.equal(draft().baseRevision, "3");
  assert.equal(draft().dirty, false);
  updateDraft(key, "equal");
  applyDiskUpdate(key, disk("equal", "4"));
  assert.equal(draft().dirty, false);
  assert.equal(draft().baseRevision, "4");
});

test("saves serialize, coalesce repeated requests and use the latest acknowledged revision", async t => {
  const { key, draft, project } = fixture(t);
  const writes: { text:string; expectedRevision:string }[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let refreshed = 0;
  project.updates.subscribe(() => { refreshed++; });
  mockIPC(async (command, args) => {
    assert.equal(command, "write_file");
    const request = args as typeof writes[number];
    writes.push(request);
    if (writes.length === 1) await gate;
    return disk(request.text, String(writes.length + 1));
  });
  updateDraft(key, "first");
  const saved = saveDraft(key);
  assert.equal(draft().saving, true);
  updateDraft(key, "next");
  assert.equal(saveDraft(key), saved);
  updateDraft(key, "last");
  assert.equal(saveDraft(key), saved);
  applyDiskUpdate(key, disk("first", "2"));
  assert.equal(draft().conflict, undefined);
  assert.equal(writes.length, 1);
  release();
  assert.ok(await saved);
  assert.deepEqual(writes.map(item => [item.text, item.expectedRevision]), [["first","1"], ["last","2"]]);
  assert.equal(draft().lastSavedRevision, "3");
  assert.equal(draft().dirty, false);
  assert.equal(refreshed, 2);
});

test("typing during a save remains dirty and ignores the self-write echo", async t => {
  const { key, draft } = fixture(t);
  mockIPC(() => disk("saved", "2"));
  updateDraft(key, "saved");
  const saving = saveDraft(key);
  updateDraft(key, "still typing");
  assert.equal(await saving, false);
  applyDiskUpdate(key, disk("saved", "2"));
  assert.equal(draft().baseText, "saved");
  assert.equal(draft().text, "still typing");
  assert.equal(draft().conflict, undefined);
  assert.equal(draft().dirty, true);
});

test("overwrite only replaces the acknowledged conflict; failed saves preserve drafts", async t => {
  const { project, key, draft } = fixture(t);
  const other = absolutePath(project, "b.md");
  t.after(() => discardDraft(other));
  openDraft(project, "b.md", disk("", "4"));
  updateDraft(other, "another");
  updateDraft(key, "mine");
  let version = "2";
  mockIPC((cmd, args) => {
    if (cmd === "read_file") return disk("newer", version);
    const { path, expectedRevision } = args as { path:string; expectedRevision:string };
    if (path === "b.md") throw "readonly";
    if (expectedRevision !== version) throw "conflict";
    return disk("mine", "4");
  });
  assert.equal(await saveAllDrafts([key, other]), false);
  assert.equal(draft().conflict?.text, "newer");
  assert.equal(draft().text, "mine");
  assert.equal(getDraft(other)?.saveError, "readonly");
  version = "3";
  assert.equal(await saveDraft(key, draft().conflict?.revision), false);
  assert.equal(draft().text, "mine");
  assert.equal(draft().conflict?.revision, "3");
  assert.ok(await saveDraft(key, draft().conflict?.revision));
  assert.equal(draft().baseRevision, "4");
  assert.equal(draft().conflict, undefined);
  assert.deepEqual(getDirtyKeys(), [other]);
});
