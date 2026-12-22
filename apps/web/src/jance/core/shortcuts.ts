import { useSyncExternalStore } from "react";

const onMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
const storageKey = "jance.shortcuts";

export function defaultShortcuts(mac: boolean) {
  const mod = mac ? "Meta+" : "Ctrl+";
  return {
    openFile: mod + "O", openFolder: mod + "Shift+O", newWindow: mod + "N", closeWindow: mod + "Shift+W",
    quick: mod + "P", switcher: mod + "K", search: mod + "Shift+F", refresh: mod + "R",
    newTab: mod + "T", close: mod + "W", reopen: mod + "Shift+T",
    nextTab: "Ctrl+Tab", prevTab: "Ctrl+Shift+Tab",
    sidebar: mod + "B", split: mod + "\\", leftGroup: mod + "1", rightGroup: mod + "2",
    git: mod + "Shift+G", commit: mod + "Enter",
    edit: mod + "E", save: mod + "S",
    find: mod + "F", goLine: mod + "G", wrap: "Alt+Z",
    larger: mod + "=", smaller: mod + "-", reset: mod + "0",
  };
}

export const defaults = defaultShortcuts(onMac);
type Bindings = typeof defaults;
export type Shortcut = keyof Bindings;
const actions = Object.keys(defaults) as Shortcut[];
const reader = new Set<Shortcut>(["find", "goLine", "wrap", "larger", "smaller", "reset"]);
const symbols: Record<string, string> = { Meta:"⌘", Alt:"⌥", Ctrl:"⌃", Shift:"⇧", Enter:"↩", Tab:"⇥" };

export function displayShortcut(value: string, mac = onMac) {
  return mac ? value.split("+").map(key => symbols[key] ?? key).join("") : value;
}

type Key = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;
export function chord(event: Key) {
  let key = event.key;
  // Option can produce a symbol instead of the underlying letter on macOS.
  if (event.altKey && /^Key[A-Z]$/.test(event.code)) key = event.code.slice(3);
  if (key.length === 1) key = key.toUpperCase();
  if (!/^(?:[A-Z0-9=+.,;/'\[\]\\`-]|F(?:[1-9]|1\d|2[0-4])|Enter|Tab)$/.test(key)) return "";
  return (event.ctrlKey ? "Ctrl+" : "") + (event.altKey ? "Alt+" : "") + (event.metaKey ? "Meta+" : "") +
    (event.shiftKey && key !== "+" ? "Shift+" : "") + (key === "+" ? "=" : key);
}

export function allowed(value: string, mac = onMac) {
  const parts = value.split("+");
  const key = parts.pop()!;
  const ctrlKey = parts.includes("Ctrl"), altKey = parts.includes("Alt"), metaKey = parts.includes("Meta");
  const shiftKey = parts.includes("Shift");
  if (!value || chord({ key, code:"", ctrlKey, altKey, metaKey, shiftKey }) !== value) return false;
  if (!ctrlKey && !altKey && !metaKey && !/^F\d+$/.test(key)) return false;
  if (key === "Tab" && !(ctrlKey && !altKey && !metaKey)) return false;
  if (mac ? metaKey && !altKey && !ctrlKey : ctrlKey && !altKey && !metaKey) {
    if (["A","C","V","X","Z","Y"].includes(key)) return false;
  }
  if (mac) {
    if (metaKey && ["Q","H","M","`",","].includes(key)) return false;
    if (metaKey && shiftKey && /^[3456]$/.test(key)) return false;
    if (value === "Ctrl+Meta+F" || value === "Ctrl+Meta+Q") return false;
  } else if (metaKey || (ctrlKey && altKey) || (altKey && ["F4","Enter"].includes(key))) return false;
  return true;
}

export function shortcutOwner(bindings: Bindings, value: string) {
  return actions.find(id => bindings[id] === value);
}

export function resolveShortcutConflict(bindings: Bindings, id: Shortcut, value: string, mac = onMac): Bindings | null {
  if (!allowed(value, mac)) return null;
  const owner = shortcutOwner(bindings, value);
  if (!owner || owner === id) return { ...bindings, [id]: value };
  const base = defaultShortcuts(mac);
  const ownerDefault = base[owner];
  const canRestoreOwner = bindings[owner] !== ownerDefault && ownerDefault !== value && !shortcutOwner(bindings, ownerDefault);
  return {
    ...bindings,
    [id]: value,
    [owner]: canRestoreOwner ? ownerDefault : bindings[id],
  };
}

export function readShortcuts(raw: string | null, mac = onMac): Bindings {
  const base = defaultShortcuts(mac);
  if (!raw) return base;
  try {
    const overrides = JSON.parse(raw);
    if (!overrides || typeof overrides !== "object") return base;
    const result = { ...base };
    const valid = actions.filter(id => typeof overrides[id] === "string" && allowed(overrides[id], mac));
    // Apply overrides atomically first (supports swapped bindings like A<->B);
    // if any collision remains (e.g. an older binding collides with a new default),
    // keep non-conflicting overrides instead of wiping the whole profile.
    for (const id of valid) result[id] = overrides[id];
    if (new Set(Object.values(result)).size === actions.length) return result;
    const safe = { ...base };
    for (const id of valid) {
      const value = overrides[id] as string;
      const owner = actions.find(other => other !== id && safe[other] === value);
      if (!owner) safe[id] = value;
    }
    return safe;
  } catch { return base; }
}

let previous: string | null = null;
let bindings = defaults;
function snapshot() {
  const raw = localStorage.getItem(storageKey);
  if (raw !== previous) {
    previous = raw;
    bindings = readShortcuts(raw);
  }
  return bindings;
}

function subscribe(change: () => void) {
  const sync = (e: StorageEvent) => { if (!e.key || e.key === storageKey) change(); };
  window.addEventListener("storage", sync);
  window.addEventListener(storageKey, change);
  return () => {
    window.removeEventListener("storage", sync);
    window.removeEventListener(storageKey, change);
  };
}

export function saveShortcuts(next: Bindings) {
  const changed = actions.filter(id => next[id] !== defaults[id]);
  if (changed.length) localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(changed.map(id => [id, next[id]]))));
  else localStorage.removeItem(storageKey);
  window.dispatchEvent(new Event(storageKey));
}

export const useBindings = () => useSyncExternalStore(subscribe, snapshot);
export function useShortcuts() {
  const current = useBindings();
  return (id: Shortcut) => displayShortcut(current[id]);
}

export function matchShortcut(event: KeyboardEvent, scope: "app" | "reader" | "editor" | "commit" = "app") {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || !onMac && event.getModifierState?.("AltGraph")) return;
  if (!event.metaKey && !event.ctrlKey && !event.altKey && !/^F\d+$/.test(event.key)) return;
  const value = chord(event);
  if (!value) return;
  const id = shortcutOwner(snapshot(), value);
  if (!id || (id === "commit" ? "commit" : id === "edit" || id === "save" ? "editor" :
    reader.has(id) ? "reader" : "app") !== scope) return;
  if (event.repeat && !["larger","smaller","nextTab","prevTab"].includes(id)) return;
  if (document.querySelector("[role=menu]:not([hidden])") ||
    (scope !== "commit" && document.querySelector("dialog[open], [role=dialog]:not([hidden])"))) return;
  const path = event.composedPath();
  const target = path[0];
  if (scope !== "commit" && target instanceof HTMLElement &&
    (target.isContentEditable || target.matches("input, textarea, select, [role=textbox]"))) {
    const inEditor = path.some(node => node instanceof HTMLElement && node.classList?.contains("file-preview-virtualizer"));
    if (!inEditor) return;
    const inSearch = path.some(node => node instanceof HTMLElement && node.hasAttribute?.("data-search-panel"));
    if (inSearch && id !== "save") return;
  }
  return id;
}
