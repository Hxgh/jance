import test from "node:test";
import assert from "node:assert/strict";
import {
  allowed, chord, defaults, defaultShortcuts, displayShortcut, matchShortcut,
  readShortcuts, resolveShortcutConflict, saveShortcuts, shortcutOwner,
} from "../apps/web/src/jance/core/shortcuts.ts";

test("default shortcuts are unique and platform aware", () => {
  const mac = defaultShortcuts(true);
  const windows = defaultShortcuts(false);
  assert.equal(new Set(Object.values(mac)).size, Object.values(mac).length);
  assert.equal(mac.openFile, "Meta+O");
  assert.equal(mac.closeWindow, "Meta+Shift+W");
  assert.equal(windows.openFile, "Ctrl+O");
  assert.equal(windows.closeWindow, "Ctrl+Shift+W");
  assert.equal(windows.nextTab, "Ctrl+Tab");
  for (const mac of [false, true]) {
    const bindings = Object.values(defaultShortcuts(mac));
    assert.equal(new Set(bindings).size, bindings.length);
    for (const value of bindings) assert.ok(allowed(value, mac), value);
  }
  assert.equal(displayShortcut("Meta+Shift+O", true), "⌘⇧O");
  assert.equal(displayShortcut("Ctrl+Shift+Tab", false), "Ctrl+Shift+Tab");
});

test("normalizes keyboard events to stored chords", () => {
  assert.equal(chord({ key: "o", code: "KeyO", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }), "Ctrl+O");
  assert.equal(chord({ key: "O", code: "KeyO", ctrlKey: false, altKey: false, shiftKey: true, metaKey: true }), "Meta+Shift+O");
  assert.equal(chord({ key: "Tab", code: "Tab", ctrlKey: true, altKey: false, shiftKey: true, metaKey: false }), "Ctrl+Shift+Tab");
  assert.equal(chord({ key: "Escape", code: "Escape", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }), "");
  assert.equal(chord({ key: "Ω", code: "KeyZ", ctrlKey: false, altKey: true, shiftKey: false, metaKey: false }), "Alt+Z");
  assert.equal(chord({ key: "+", code: "Equal", ctrlKey: false, altKey: false, shiftKey: true, metaKey: true }), "Meta+=");
});

test("rejects unsafe or reserved bindings", () => {
  assert.equal(allowed(""), false);
  assert.equal(allowed("A"), false);
  assert.equal(allowed("Ctrl+A", false), false);
  assert.equal(allowed("Meta+Q", true), false);
  assert.equal(allowed("Meta+O", true), true);
  assert.equal(allowed("Ctrl+Tab", false), true);
  for (const platform of [false, true]) {
    for (const key of ["A","C","V","X","Y","Z"]) {
      assert.equal(allowed((platform ? "Meta+" : "Ctrl+") + key, platform), false);
    }
  }
  assert.equal(allowed("Alt+F4", false), false);
  assert.equal(allowed("Meta+Shift+4", true), false);
  assert.equal(allowed("Ctrl+Meta+F", true), false);
});

test("reads valid overrides while ignoring invalid or conflicting values", () => {
  const raw = JSON.stringify({ openFile: "Meta+J", close: "Meta+Q", sidebar: "A" });
  const bindings = readShortcuts(raw, true);
  assert.equal(bindings.openFile, "Meta+J");
  assert.equal(bindings.switcher, "Meta+K");
  assert.equal(bindings.close, "Meta+W");
  assert.equal(bindings.sidebar, "Meta+B");
  assert.equal(shortcutOwner(bindings, "Meta+J"), "openFile");
  assert.deepEqual(readShortcuts(JSON.stringify({ openFile: "Meta+K" }), true), defaultShortcuts(true));
  assert.deepEqual(readShortcuts(JSON.stringify({ openFile: "Meta+W" }), true), defaultShortcuts(true));
  const partial = readShortcuts(JSON.stringify({ openFile: "Meta+W", quick: "Meta+J" }), true);
  assert.equal(partial.openFile, "Meta+O");
  assert.equal(partial.quick, "Meta+J");
  const swapped = readShortcuts(JSON.stringify({ quick: "Meta+K", switcher: "Meta+P" }), true);
  assert.equal(swapped.quick, "Meta+K");
  assert.equal(swapped.switcher, "Meta+P");
  assert.deepEqual(readShortcuts("{", false), defaultShortcuts(false));
  assert.deepEqual(readShortcuts("null", true), defaultShortcuts(true));
});

test("conflict resolution restores customized owners when free and otherwise swaps cleanly", () => {
  const base = defaultShortcuts(true);
  const customized = { ...base, openFolder: "Ctrl+R" };
  const reclaimed = resolveShortcutConflict(customized, "switcher", "Ctrl+R", true)!;
  assert.equal(reclaimed.switcher, "Ctrl+R");
  assert.equal(reclaimed.openFolder, "Meta+Shift+O");
  assert.equal(new Set(Object.values(reclaimed)).size, Object.keys(base).length);
  const swapped = resolveShortcutConflict(base, "switcher", "Meta+P", true)!;
  assert.equal(swapped.switcher, "Meta+P");
  assert.equal(swapped.quick, "Meta+K");
  assert.equal(new Set(Object.values(swapped)).size, Object.keys(base).length);
  assert.equal(resolveShortcutConflict(base, "switcher", "Meta+Q", true), null);
});

test("scope, focus, IME and repeat guard shortcuts, and new settings are read without reloading", t => {
  const store = new Map<string, string>();
  let modal = false;
  class Element {
    matches() { return true; }
  }
  const environment = {
    localStorage: {
      getItem: (name: string) => store.get(name) ?? null,
      setItem: (name: string, value: string) => store.set(name, value),
      removeItem: (name: string) => store.delete(name),
    },
    window: new EventTarget(), document: { querySelector: (selector:string) => modal && selector.includes("dialog") }, HTMLElement: Element,
  };
  for (const [key, value] of Object.entries(environment)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable:true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : Reflect.deleteProperty(globalThis, key));
  }
  const mac = defaults.openFile.startsWith("Meta+");
  const event = (key: string, extra = {}) => ({
    key, code:"", metaKey:mac, ctrlKey:!mac, composedPath:() => [], ...extra,
  } as KeyboardEvent);
  const input = { composedPath: () => [new Element()] };
  assert.equal(matchShortcut(event("o")), "openFile");
  assert.equal(matchShortcut(event("k")), "switcher");
  assert.equal(matchShortcut(event("w")), "close");
  assert.equal(matchShortcut(event("w", { shiftKey:true })), "closeWindow");
  assert.equal(matchShortcut(event("w", { repeat:true })), undefined);
  assert.equal(matchShortcut(event("w", { shiftKey:true, repeat:true })), undefined);
  for (const guard of [input, { isComposing:true }, { keyCode:229 }, { repeat:true }, { defaultPrevented:true }]) {
    assert.equal(matchShortcut(event("o", guard)), undefined);
  }
  assert.equal(matchShortcut(event("f"), "app"), undefined);
  assert.equal(matchShortcut(event("f"), "reader"), "find");
  assert.equal(matchShortcut(event("Enter", input), "commit"), "commit");
  assert.equal(matchShortcut(event("Enter", input), "app"), undefined);
  assert.equal(matchShortcut(event("Enter", { ...input, repeat:true }), "commit"), undefined);
  modal = true;
  assert.equal(matchShortcut(event("o")), undefined);
  assert.equal(matchShortcut(event("f"), "reader"), undefined);
  assert.equal(matchShortcut(event("Enter", input), "commit"), "commit");
  modal = false;
  saveShortcuts({ ...defaults, openFile:mac ? "Meta+J" : "Ctrl+J" });
  assert.equal(matchShortcut(event("o")), undefined);
  assert.equal(matchShortcut(event("j")), "openFile");
  // A sibling window overwrites the same origin's storage.
  store.set("jance.shortcuts", JSON.stringify({ find:mac ? "Meta+J" : "Ctrl+J" }));
  assert.equal(matchShortcut(event("j"), "reader"), "find");
  saveShortcuts(defaults);
  assert.equal(store.size, 0);
  assert.equal(matchShortcut(event("o")), "openFile");
  assert.equal(matchShortcut(event("k")), "switcher");
  assert.equal(matchShortcut(event("w")), "close");
  assert.equal(matchShortcut(event("w", { shiftKey:true })), "closeWindow");
  assert.equal(matchShortcut(event("w", { repeat:true })), undefined);
  assert.equal(matchShortcut(event("w", { shiftKey:true, repeat:true })), undefined);
});
