import { initial, isExternal, normalize, reduce, type Page, type Session, type Tab } from "./tabs.ts";
import type { Project } from "./bridge";

export type Snapshot = { session: Session; sidebar: boolean };
function key(root: string) {
  const path = root.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
  return "jance.view.2:" + path.replace(/^[a-z]:(?=[\\/])/, drive => drive.toUpperCase());
}
const lastWritten = new Map<string, string>();
// Other windows can save or clear the same workspace.
if (typeof window !== "undefined") window.addEventListener("storage", event => {
  if (event.key === null) lastWritten.clear();
  else lastWritten.delete(event.key);
});

function migrate(state: Session): Session {
  if (typeof state.ratio === "number") return state;
  // v0.2 stored an optional right-hand page inside every file tab.
  type Legacy = Tab & { left: Page; right?: Page; ratio?: number };
  const old = state.tabs as Legacy[];
  const tabs: Tab[] = [], rightIds: number[] = [];
  let nextId = state.nextId;
  for (const { left, right, ratio: _, ...tab } of old) {
    tabs.push({ ...tab, page:left, group:0 });
    if (!right) continue;
    let pair = tabs.find(t => t.group === 1 && t.page.path === right.path);
    if (!pair) {
      pair = { kind:"file", id:nextId++, page:right, group:1 };
      tabs.push(pair);
    }
    if (tab.id === state.recent[0]) rightIds.unshift(pair.id);
    else rightIds.push(pair.id);
  }
  const ratio = old.find(t => t.id === state.recent[0])?.ratio ?? 50;
  return { ...state, tabs, nextId, ratio, recent:[...state.recent, ...new Set(rightIds)] };
}

export function restore(project?: Project): Snapshot {
  const defaults: Snapshot = { session:initial, sidebar:true };
  if (!project) return defaults;
  try {
    const saved: Partial<Snapshot> & { session?: Session } | null = JSON.parse(localStorage.getItem(key(project.root)) || "null");
    if (!saved?.session) throw new Error("missing");
    const migrated = migrate(saved.session);
    const sidebar = typeof saved.sidebar === "boolean" ? saved.sidebar : true;
    // Directory tabs in 0.3/0.4 are now breadcrumb menus. Preserve remaining panes and MRU.
    const state = normalize({ ...migrated, closed: [],
      tabs: migrated.tabs.filter(tab => tab.kind === "file" || tab.kind === "diff") });
    if (!state.tabs.length && !project.file) {
      return { session:initial, sidebar: migrated.tabs.length ? true : sidebar };
    }
    if (state.tabs.length && state.tabs.every(tab =>
      typeof tab.page.path === "string" && tab.page.position.pages.length && [0,1].includes(tab.group)) &&
      state.tabs.some(tab => tab.id === state.recent[0])) {
      return { session:state, sidebar };
    }
  } catch { /* missing, incomplete or unavailable storage */ }
  if (project.file) defaults.session = reduce(initial, { type:"open", path:project.name });
  return defaults;
}

export function remember(root: string, view: Snapshot) {
  try {
    const { session, sidebar } = view;
    // External documents belong to the live window, not to the persisted folder.
    const tabs = session.tabs.filter(tab => tab.kind !== "review" && !isExternal(tab.page.path));
    const saved = normalize({ ...session, tabs, closed:[] });
    const name = key(root);
    const json = JSON.stringify({ sidebar, session:saved });
    if (lastWritten.get(name) === json) return;
    localStorage.setItem(name, json);
    lastWritten.set(name, json);
  } catch { /* Full storage must not interrupt reading. */ }
}
