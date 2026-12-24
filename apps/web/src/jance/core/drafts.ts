import { useEffect, useSyncExternalStore } from "react";
import { absolutePath, readFile, writeFile, type FileVersion, type Preview, type Project } from "./bridge.ts";
import { basename, isExternal, matchesPath, rewritePath, type Tab } from "./tabs.ts";

type Disk = Pick<FileVersion, "revision" | "encoding" | "eol"> & { text: string };
export type Draft = {
  key: string; projectId: number; path: string; name: string; refresh: () => void;
  baseText: string; baseRevision: string; encoding: Disk["encoding"]; eol: Disk["eol"];
  text: string; dirty: boolean; saving: boolean; saveError?: string;
  conflict?: Disk; lastSavedRevision?: string;
};

// One store per WebView. Only open readers hold clean drafts; pending edits
// outlive tab switches and workspace remounts but are never persisted.
const drafts = new Map<string, Draft>();
const composing = new Map<string, { key: string; disk?: Disk }>();
const listeners = new Set<() => void>();
let pending = new Set<string>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish(key: string, draft?: Draft) {
  if (draft) drafts.set(key, draft);
  else drafts.delete(key);
  if (!!(draft?.dirty || draft?.saving) !== pending.has(key)) {
    pending = new Set(pending);
    if (draft?.dirty || draft?.saving) pending.add(key);
    else pending.delete(key);
  }
  for (const listener of listeners) listener();
  return draft;
}

export const getDraft = (key: string) => drafts.get(key);
// Cleanup closures must follow migrated readers until React remounts the panes.
const readers = new Map<string, { key: string; count: number }>();
export function useDraft(key: string) {
  useEffect(() => {
    if (!key) return;
    const reader = readers.get(key) ?? { key, count:0 };
    reader.count++;
    readers.set(key, reader);
    return () => {
      const key = reader.key;
      if (readers.get(key) !== reader) return;
      const left = (readers.get(key)?.count ?? 1) - 1;
      if (left > 0) reader.count = left;
      else {
        readers.delete(key);
        if (!pending.has(key)) discardDraft(key);
      }
    };
  }, [key]);
  return useSyncExternalStore(subscribe, () => getDraft(key));
}
export const useDirtyKeys = (): ReadonlySet<string> => useSyncExternalStore(subscribe, () => pending);
export const useSaving = (keys: string[]) => useSyncExternalStore(subscribe, () => keys.some(key => getDraft(key)?.saving));
export const getDirtyKeys = () => [...pending];

function underPath(project: Project, draft: Draft | undefined, path: string, isDir: boolean) {
  return !project.file && draft?.projectId === project.id && matchesPath(draft.path, path, isDir);
}

export function dirtyKeysUnderPath(project: Project, path: string, isDir: boolean) {
  return [...pending].filter(key => underPath(project, drafts.get(key), path, isDir));
}

export function discardDraftsUnderPath(project: Project, path: string, isDir: boolean) {
  for (const [key, draft] of drafts) {
    if (underPath(project, draft, path, isDir)) discardDraft(key);
  }
}

export function renameDraftPaths(project: Project, oldPath: string, newPath: string, isDir: boolean) {
  if (oldPath === newPath) return;
  const moved = [...drafts.values()].filter(draft => underPath(project, draft, oldPath, isDir));
  if (!moved.length) return;
  pending = new Set(pending);
  for (const draft of moved) {
    const path = rewritePath(draft.path, oldPath, newPath, isDir);
    const key = absolutePath(project, path);
    drafts.delete(draft.key);
    drafts.set(key, { ...draft, key, path, name:basename(path) });
    if (pending.delete(draft.key)) pending.add(key);
    function migrate<T extends { key: string }>(store: Map<string, T>) {
      const item = store.get(draft.key);
      if (!item) return;
      store.delete(draft.key);
      item.key = key;
      store.set(key, item);
    }
    migrate(readers);
    migrate(composing);
    migrate(saves);
  }
  for (const listener of listeners) listener();
}
// A folder may overlap another open root, or own the last read of a
// window-wide external document. Closing it must not discard a shared draft
// or leave future saves pointing at a revoked workspace.
export function planProjectClose(remaining: Project[], tabs: (project: Project) => Tab[], documents: Tab[]) {
  const closing = new Set(pending);
  const retained = new Map<string, { project: Project; path: string }>();
  function retain(project: Project, path: string) {
    const key = absolutePath(project, path);
    if (closing.delete(key)) retained.set(key, { project, path });
  }
  for (const project of remaining) {
    if (project.file) continue;
    for (const tab of tabs(project)) {
      if (tab.kind === "file" && !isExternal(tab.page.path)) retain(project, tab.page.path);
    }
  }
  const next = remaining.find(project => !project.file) ?? remaining[0];
  if (next) for (const doc of documents) retain(next, doc.page.path);
  return {
    keys:[...closing],
    transfer() {
      for (const [key, { project, path }] of retained) {
        const draft = getDraft(key);
        if (draft && !remaining.some(item => item.id === draft.projectId)) {
          publish(key, { ...draft, projectId:project.id, path, refresh:project.updates.refresh });
        }
      }
    },
  };
}
export function hasOtherOpenTab(tabs: Tab[], tab: Tab, project?: Project) {
  const key = (path: string) => project ? absolutePath(project, path) : path;
  return tab.kind === "file" && tabs.some(other => other.id !== tab.id && other.kind === "file" &&
    key(other.page.path) === key(tab.page.path));
}

const normalize = (text: string) => text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text;
function fromDisk(disk: Disk) {
  return {
    baseRevision:disk.revision, baseText:disk.text, text:disk.text, encoding:disk.encoding, eol:disk.eol,
    dirty:false, saving:false, conflict:undefined, saveError:undefined,
  };
}

export function openDraft(project: Project, path: string, disk: Preview) {
  if (!disk.editable) return;
  const key = absolutePath(project, path);
  const draft = getDraft(key);
  const origin = { key, projectId:project.id, path, name:basename(path), refresh:project.updates.refresh };
  if (!draft) return publish(key, { ...origin, ...fromDisk(disk) });
  if (draft.projectId !== project.id) publish(key, { ...draft, ...origin });
  return applyDiskUpdate(key, disk);
}

// Marked text lives in WebKit, not yet in draft.text. Don't reload the
// document underneath it if a different window saves during candidate entry.
export function beginComposition(key: string) {
  const session: { key: string; disk?: Disk } = { key };
  composing.set(key, session);
  return () => {
    const key = session.key;
    if (composing.get(key) !== session) return;
    composing.delete(key);
    if (session.disk) applyDiskUpdate(key, session.disk);
  };
}

export function applyDiskUpdate(key: string, disk: Disk) {
  const draft = getDraft(key);
  if (!draft || draft.saving) return draft;
  const session = composing.get(key);
  if (session && !draft.dirty) {
    session.disk = disk;
    return draft;
  }
  if (disk.revision === draft.baseRevision) {
    return draft.conflict ? publish(key, { ...draft, conflict:undefined }) : draft;
  }
  if (draft.dirty && normalize(disk.text) !== normalize(draft.text)) {
    return publish(key, { ...draft, conflict:disk, saveError:undefined });
  }
  return publish(key, { ...draft, ...fromDisk(disk) });
}

export function updateDraft(key: string, text: string) {
  const draft = getDraft(key);
  if (!draft || draft.text === text) return;
  const dirty = normalize(text) !== normalize(draft.baseText);
  if (!dirty && draft.conflict) return revertDraft(key);
  publish(key, { ...draft, text:dirty ? text : draft.baseText, dirty, saveError:undefined });
}

export function revertDraft(key: string) {
  const draft = getDraft(key);
  if (!draft || draft.saving) return;
  publish(key, draft.conflict ? { ...draft, ...fromDisk(draft.conflict) } :
    { ...draft, text:draft.baseText, dirty:false, saveError:undefined });
}

export function dismissSaveError(key: string) {
  const draft = getDraft(key);
  if (draft) publish(key, { ...draft, saveError:undefined });
}

export function discardDraft(key: string) {
  composing.delete(key);
  saves.delete(key);
  if (drafts.has(key)) publish(key);
}

type Save = { key: string; queued: boolean; promise: Promise<boolean> };
const saves = new Map<string, Save>();

async function flush(job: Save, overwriteRevision?: string) {
  try {
    do {
      const draft = getDraft(job.key);
      if (!draft?.dirty) return true;
      job.queued = false;
      publish(job.key, { ...draft, saving:true, saveError:undefined });
      let result: FileVersion;
      try {
        // Overwrite only the version shown in the conflict prompt. A third
        // save from another window must trigger a fresh conflict.
        result = await writeFile(draft.projectId, draft.path, draft.text, overwriteRevision ?? draft.baseRevision,
          draft.encoding, draft.eol);
      } catch (error) {
        const current = getDraft(job.key);
        if (!current || saves.get(job.key) !== job) return false;
        publish(job.key, { ...current, saving:false, saveError:String(error) });
        if (error === "conflict") {
          // A watcher can miss the change, e.g. while the window was hidden.
          const disk = await readFile(current.projectId, current.path).catch(() => undefined);
          if (disk?.editable && saves.get(job.key) === job) applyDiskUpdate(job.key, disk);
        }
        return false;
      }
      const current = getDraft(job.key);
      if (!current || saves.get(job.key) !== job) return false;
      const dirty = normalize(current.text) !== normalize(draft.text);
      publish(job.key, { ...current, ...fromDisk({ ...result, text:draft.text }),
        text:current.text, dirty, lastSavedRevision:result.revision });
      current.refresh();
      overwriteRevision = undefined;
    } while (job.queued);
    return !getDraft(job.key)?.dirty;
  } finally {
    if (saves.get(job.key) === job) saves.delete(job.key);
  }
}

export function saveDraft(key: string, overwriteRevision?: string): Promise<boolean> {
  const active = saves.get(key);
  if (active) {
    active.queued = true;
    return active.promise;
  }
  if (!getDraft(key)?.dirty) return Promise.resolve(true);
  const job: Save = { key, queued:false, promise:Promise.resolve(false) };
  saves.set(key, job);
  job.promise = flush(job, overwriteRevision);
  return job.promise;
}

export async function saveAllDrafts(keys: string[]) {
  const results = await Promise.all(keys.map(key => saveDraft(key)));
  return results.every(Boolean) && keys.every(key => !pending.has(key));
}
