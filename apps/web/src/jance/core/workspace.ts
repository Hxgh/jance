import { absolutePath, type Project } from "./bridge.ts";
import { isExternal, normalize as normalizeSession, reduce, type Action, type Session, type Tab } from "./tabs.ts";

export function windowDocuments(project: Project, session: Session): Tab[] {
  return session.tabs.filter(tab => tab.kind === "file" && (project.file || isExternal(tab.page.path)))
    .map(tab => isExternal(tab.page.path) ? tab : { ...tab, page:{ ...tab.page, path:project.root } });
}

// A standalone document can also be reached from a folder in this window.
// Keep its original grant and tab identity for tree clicks and quick open.
export function reduceWorkspace(state: Session, action: Action, project?: Project): Session {
  if (project && !project.file && action.type === "open" && action.staged === undefined && !isExternal(action.path)) {
    const key = absolutePath(project, action.path);
    const doc = state.tabs.find(tab => tab.kind === "file" && isExternal(tab.page.path) && absolutePath(project, tab.page.path) === key);
    if (doc) return reduce(state, { ...action, path:doc.page.path });
  }
  return reduce(state, action);
}

// Numeric tab IDs and MRU lists belong to the destination workspace. Reconcile
// absolute documents by path and pane, keeping their live reader positions.
export function withWindowDocuments(session: Session, documents: readonly Tab[], project: Project): Session {
  const tabs = session.tabs.filter(tab => !isExternal(tab.page.path));
  let nextId = session.nextId;
  for (const doc of documents) {
    const key = absolutePath(project, doc.page.path);
    const index = tabs.findIndex(tab => tab.kind === "file" && tab.group === doc.group && absolutePath(project, tab.page.path) === key);
    if (index !== -1) {
      const previous = tabs[index];
      tabs[index] = { ...doc, id:previous.id, pinned:previous.pinned || doc.pinned, preview:false };
    } else {
      const previous = session.tabs.find(tab => tab.kind === "file" && tab.group === doc.group && tab.page.path === doc.page.path);
      tabs.push({ ...doc, id:previous?.id ?? nextId++ });
    }
  }
  tabs.sort((a,b) => a.group - b.group || Number(!!b.pinned) - Number(!!a.pinned));
  const next = normalizeSession({ ...session, tabs, nextId });
  if (!next.recent.length && next.tabs.length) next.recent.push(next.tabs[0].id);
  return next;
}

/** Window-level folder and external document model used by the shell and OS-open router. */
export type Collection = {
  items: Project[];
  active?: Project;
  select: (project: Project, path?: string | null) => void;
  close: (project: Project) => void;
  add: () => void;
};
export type FolderWorkspace = Project;
export type ExternalTab = { path: string; id: string; preview?: boolean };
export type WindowModel = {
  workspaces: FolderWorkspace[];
  activeWorkspaceId?: number;
  externalTabs: ExternalTab[];
};
export type ExternalFileOpenMode = "documentWindow" | "activeWindow" | "newWindow";
export type ExternalRoute =
  | { kind: "workspace"; workspace: FolderWorkspace; path: string }
  | { kind: "document"; path: string; aggregate: boolean }
  | { kind: "newWindow"; path: string };

function normalize(path: string) {
  return path.replaceAll("\\", "/").replace(/\/+/g, "/").replace(/\/$/, "").toLowerCase();
}
function contains(root: string, path: string) {
  const base = normalize(root);
  const target = normalize(path);
  return target === base || target.startsWith(base + "/");
}

/** Decide where an incoming OS file should be opened without disrupting code workspaces. */
export function routeExternalOpen(path: string, windows: WindowModel[], activeWindowIndex: number, mode: ExternalFileOpenMode = "documentWindow"): ExternalRoute {
  if (mode === "newWindow") return { kind: "newWindow", path };
  if (mode === "activeWindow") return windows[activeWindowIndex] ? { kind:"document", path, aggregate:false } : { kind:"newWindow", path };
  for (const window of windows) {
    const workspace = window.workspaces.find(item => !item.file && contains(item.root, path));
    if (workspace) return { kind: "workspace", workspace, path };
  }
  const documentIndex = windows.findIndex(window => window.workspaces.every(item => item.file) &&
    (window.externalTabs.length > 0 || window.workspaces.length > 0));
  if (documentIndex >= 0) return { kind: "document", path, aggregate: true };
  // A focused standalone window with no tabs is also a safe document target.
  const active = windows[activeWindowIndex];
  if (active && active.workspaces.length === 0) return { kind: "document", path, aggregate: true };
  return { kind: "newWindow", path };
}

export function addExternalTab(model: WindowModel, path: string): WindowModel {
  if (model.externalTabs.some(tab => normalize(tab.path) === normalize(path))) return model;
  const id = `external:${normalize(path)}`;
  return { ...model, externalTabs: [...model.externalTabs, { id, path }] };
}

