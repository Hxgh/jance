import { initial, isExternal, normalize, reduce, type Page, type Session, type Tab } from "./tabs.ts";
import type { Project } from "./bridge";

export type Snapshot = { session: Session; width: number; sidebar: boolean };
const key = (root: string) => "jance.view.2:" + root;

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
  const defaults = { session:initial, width:236, sidebar:true };
  if (!project) return defaults;
  try {
    const saved: Snapshot = JSON.parse(localStorage.getItem(key(project.root)) || "null");
    const state = migrate(saved.session);
    if (state.tabs.length && state.tabs.every(tab =>
      typeof tab.page.path === "string" && tab.page.position.pages.length && [0,1].includes(tab.group)) &&
      state.tabs.some(tab => tab.id === state.recent[0]) && Number.isFinite(saved.width)) {
      return { ...saved, session:state };
    }
  } catch { /* missing, incomplete or unavailable storage */ }
  if (project.file) defaults.session = reduce(initial, { type:"open", path:project.name });
  return defaults;
}

export function remember(root: string, view: Snapshot) {
  try {
    const { session, ...layout } = view;
    // An OS drop grants access to that exact external file for this workspace session only.
    const tabs = session.tabs.filter(tab => !isExternal(tab.page.path));
    const saved = normalize({ ...session, tabs, closed:[] });
    localStorage.setItem(key(root), JSON.stringify({ ...layout, session:saved }));
  } catch { /* Full storage must not interrupt reading. */ }
}
