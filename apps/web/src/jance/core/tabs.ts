export type Position = { top: number; pages: number[] };
export type Page = { path: string; position: Position; jump?: number; source?: boolean };
export type Comparison = { kind: "commit" | "branch"; reference: string };
export const sameScope = (a?: Comparison, b?: Comparison) => a?.kind === b?.kind && a?.reference === b?.reference;
export type Group = 0 | 1;
export type Tab = { id: number; page: Page; group: Group; pinned?: boolean; preview?: boolean } &
  ({ kind: "file" | "review" } | { kind: "diff"; staged: boolean; scope?: Comparison });
export type Session = { tabs: Tab[]; recent: number[]; closed: Tab[]; nextId: number; ratio: number };
export const initial: Session = { tabs: [], recent: [], closed: [], nextId: 1, ratio: 50 };

export type Destination = { group: Group; edge?: "left" | "right"; before?: number };
export type Action =
  | { type: "review" | "exitReview"; group: Group }
  | { type: "removeReviews" }
  | { type: "renamePath"; oldPath: string; newPath: string; isDir: boolean }
  | { type: "removePath"; path: string; isDir: boolean }
  | { type: "open"; path: string; staged?: boolean; preview?: boolean; scope?: Comparison; line?: number; destination?: Destination }
  | { type: "pin" | "others" | "closeAll" | "closeRight" | "keep" | "focus" | "close"; id: number }
  | { type: "move"; id: number; destination: Destination }
  | { type: "restore" | "toggle" | "merge" | "swap" }
  | { type: "split"; id: number }
  | { type: "resize"; ratio: number };

export const isExternal = (path: string) => path.startsWith("/") || /^[a-z]:[\\/]|^\\\\/i.test(path);
export function matchesPath(candidate: string, target: string, isDir: boolean) {
  return !isExternal(candidate) && (candidate === target || (isDir && candidate.startsWith(target + "/")));
}
export function rewritePath(candidate: string, oldPath: string, newPath: string, isDir: boolean) {
  return matchesPath(candidate, oldPath, isDir) ? newPath + candidate.slice(oldPath.length) : candidate;
}
export const looksLikePath = (raw: string) => {
  const value = raw.trim().replace(/^(['"])(.*)\1$/, "$2");
  return isExternal(value) || /^~(?:[\\/]|$)|^file:\/\//i.test(value);
};
export const basename = (path: string) => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
export const other = (group: Group): Group => group === 0 ? 1 : 0;
export const inGroup = (state: Session, group: Group) => state.tabs.filter(tab => tab.group === group);
// A Git tab is a permanent affordance, not a document or a reason to open a split.
export function stripTabs(state: Session, group: Group, repository: boolean): Tab[] {
  const tabs = inGroup(state, group);
  const files = tabs.filter(tab => tab.kind !== "review");
  if (!repository) return files;
  return [tabs.find(tab => tab.kind === "review") ?? {
    id: -(group + 1), group, kind:"review", pinned:true, page:{ path:"", position:{ top:0, pages:[0] } },
  }, ...files];
}
export function activeTab(state: Session, group?: Group) {
  const tabs = group === undefined ? state.tabs : inGroup(state, group);
  for (const id of state.recent) {
    const tab = tabs.find(tab => tab.id === id);
    if (tab) return tab;
  }
  return tabs[0];
}

function sameDocument(a: Tab, b: Tab) {
  return a.page.path === b.page.path && (a.kind !== "diff" ? a.kind === b.kind
    : b.kind === "diff" && a.staged === b.staged && sameScope(a.scope, b.scope));
}

function focus(state: Session, id: number): Session {
  if (id === state.recent[0]) return state;
  return { ...state, recent: [id, ...state.recent.filter(old => old !== id)] };
}

// Keep the left group present whenever anything is open. The first MRU entry
// in each group is its visible tab, independent of which group has focus.
export function normalize(state: Session): Session {
  const hasLeft = state.tabs.some(tab => tab.group === 0);
  const tabs = hasLeft ? state.tabs : state.tabs.map(tab => ({ ...tab, group: 0 as const }));
  const ids = new Set(tabs.map(tab => tab.id));
  return { ...state, tabs, recent: state.recent.filter(id => ids.has(id)) };
}

function insert(state: Session, tab: Tab, before?: number): Session {
  const tabs = state.tabs.slice();
  const index = tabs.findIndex(item => item.group === tab.group && item.id === before);
  tabs.splice(index < 0 ? tabs.length : index, 0, tab);
  tabs.sort((a, b) => a.group - b.group || Number(!!b.pinned) - Number(!!a.pinned));
  return focus({ ...state, tabs, nextId: Math.max(tab.id + 1, state.nextId) }, tab.id);
}

function merge(state: Session) {
  const tabs: Tab[] = [];
  const active = activeTab(state);
  for (const item of state.tabs) {
    const tab = { ...item, group: 0 as const, preview: false };
    const index = tabs.findIndex(old => sameDocument(old, tab));
    if (index < 0) tabs.push(tab);
    else {
      const old = tabs[index];
      tabs[index] = { ...(item === active ? tab : old), pinned: old.pinned || tab.pinned };
    }
  }
  tabs.sort((a,b) => Number(!!b.pinned) - Number(!!a.pinned));
  return normalize({ ...state, tabs });
}

export function reduce(state: Session, action: Action): Session {
  const { tabs, nextId, closed } = state;
  const current = activeTab(state);
  const item = "id" in action ? tabs.find(t => t.id === action.id) : current;
  const dual = tabs.some(t => t.group === 1);
  switch (action.type) {
    case "review": {
      const review = stripTabs(state, action.group, true)[0];
      return review.id > 0 ? focus(state, review.id) : normalize(insert(state, { ...review, id:nextId }));
    }
    case "exitReview":
      return normalize({ ...state, tabs: tabs.filter(t => !(t.kind === "review" && t.group === action.group)) });
    case "removeReviews": return normalize({ ...state, tabs:tabs.filter(t => t.kind !== "review") });
    case "renamePath": {
      const rename = (tab: Tab): Tab => {
        const path = rewritePath(tab.page.path, action.oldPath, action.newPath, action.isDir);
        return tab.kind === "review" || path === tab.page.path ? tab : { ...tab, page:{ ...tab.page, path } };
      };
      return { ...state, tabs:tabs.map(rename), closed:closed.map(rename) };
    }
    case "removePath": {
      const keep = (tab: Tab) => tab.kind === "review" || (tab.kind === "diff" && !!tab.scope) ||
        !matchesPath(tab.page.path, action.path, action.isDir);
      const remaining = tabs.filter(keep);
      const next = normalize({ ...state, tabs:remaining, closed:closed.filter(keep) });
      const same = current && !keep(current) && activeTab({ ...state, tabs:remaining }, current.group);
      return same ? focus(next, same.id) : next;
    }
    case "resize": return { ...state, ratio: Math.min(80, Math.max(20, action.ratio)) };
    case "swap": return dual ? { ...state, tabs: tabs.map(t => ({ ...t, group: other(t.group) })) } : state;
    case "merge": return merge(state);
    case "toggle":
      if (dual) return merge(state);
      return current ? reduce(state, { type: "split", id: current.id }) : state;
    case "restore": {
      const [tab, ...rest] = closed;
      if (!tab) return state;
      const next = { ...state, closed: rest };
      const existing = tabs.find(t => t.group === tab.group && sameDocument(t, tab));
      if (existing) return reduce(focus(next, existing.id), { type: "keep", id: existing.id });
      return normalize(insert(next, { ...tab, preview: false }));
    }
    case "open": {
      const { path, staged, destination, line } = action;
      const group = destination?.edge && !dual && current ? 1 : destination?.group ?? current?.group ?? 0;
      const page: Page = { path, position: { top: 0, pages: [0] }, ...(line ? { jump:line, source:true } : {}) };
      const preview = action.preview === true && staged === undefined && !line;
      const tab: Tab = staged === undefined
        ? { id: nextId, kind: "file", page, group, preview }
        : { id: nextId, kind: "diff", page, group, staged, scope: action.scope };
      const existing = tabs.find(t => t.group === group && sameDocument(t, tab));
      if (existing) {
        const focused = focus(state, existing.id);
        if (line) return { ...focused, tabs: tabs.map(t => t === existing ? { ...t, page, preview:false } : t) };
        return preview ? focused : reduce(focused, { type: "keep", id: existing.id });
      }
      const replace = preview && tabs.find(t => t.group === group && t.preview);
      if (replace) return focus({ ...state, nextId: nextId + 1,
        tabs: tabs.map(t => t === replace ? tab : t),
        recent: state.recent.filter(id => id !== replace.id) }, nextId);
      const base = current && !dual && group === 1 ? reduce(state, {type:"keep",id:current.id}) : state;
      const next = normalize(insert(base, tab, destination?.before));
      return destination?.edge === "left" && !dual ? reduce(next, { type:"swap" }) : next;
    }
  }
  if (!item) return state;
  if (item.kind === "review" && action.type !== "focus" && action.type !== "split") return state;
  switch (action.type) {
    case "focus": return focus(state, item.id);
    case "keep": return item.preview ? { ...state, tabs: tabs.map(t => t === item ? { ...t, preview:false } : t) } : state;
    case "pin": {
      const next = tabs.map(t => t === item ? { ...t, pinned: !t.pinned, preview:false } : t);
      return { ...state, tabs: next.sort((a,b) => Number(!!b.pinned) - Number(!!a.pinned)) };
    }
    case "split": {
      const group = other(item.group);
      const next = reduce(state, { type:"keep", id:item.id });
      const existing = tabs.find(t => t.group === group && sameDocument(t, item));
      if (existing) return reduce(focus(next, existing.id), { type:"keep", id:existing.id });
      return insert(next, { ...item, group, id:nextId, preview:false, pinned:item.kind === "review", page:structuredClone(item.page) });
    }
    case "move": {
      const { group, edge, before } = action.destination;
      if (!dual && edge && tabs.length === 1) {
        const split = reduce(state, { type:"split", id:item.id });
        return edge === "left" ? reduce(split, { type:"swap" }) : split;
      }
      const target = edge && !dual ? 1 : group;
      if (target === item.group && before === item.id) return state;
      const existing = tabs.find(t => t !== item && t.group === target && sameDocument(t, item));
      const rest = { ...state, tabs: tabs.filter(t => t !== item && t !== existing) };
      const moved = insert(rest, { ...item, group:target, preview:false, pinned:item.pinned || existing?.pinned }, before);
      const next = normalize(moved);
      return !dual && edge === "left" ? reduce(next, { type:"swap" }) : next;
    }
    case "others": case "closeAll": case "closeRight": case "close": {
      const removed = tabs.filter((t,index) => action.type === "close" ? t === item :
        t.group === item.group && !t.pinned && (action.type === "closeAll" ||
          (action.type === "others" ? t !== item : index > tabs.indexOf(item))));
      const remaining = tabs.filter(t => !removed.includes(t));
      const next = normalize({ ...state, tabs:remaining, closed:[...removed.reverse(), ...closed].slice(0,20) });
      if (current && removed.includes(current)) {
        const same = activeTab({ ...state, tabs:remaining }, current.group);
        if (same) return focus(next, same.id);
      }
      return next;
    }
  }
}
