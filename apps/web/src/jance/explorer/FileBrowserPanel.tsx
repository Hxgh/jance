import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch } from "react";
import { ContextMenu } from "@base-ui/react/context-menu";
import { all, directories, type Batch } from "../core/updates";
import { hasSource } from "../core/fileKind";
import { FileTree, useFileTree, useFileTreeSearch, useFileTreeSelector } from "@pierre/trees/react";
import { canOpen, createDirectory, createFile, listDirectory, fileAction, renameEntry, searchTree, stopSearch, type Change, type Project, type RenamedEntry, type Results } from "../core/bridge";
import type { FileTreeOptions, GitStatus } from "@pierre/trees";
import { errorMessage, pierreTreeLabels, type Translate } from "../core/i18n";
import { rewritePath, type Action, type Group } from "../core/tabs";
import { treeMatches } from "./filePath";

import { T3_PIERRE_ICONS } from "~/pierre-icons";
import { PIERRE_TREE_UNSAFE_CSS, pierreTreeStyle, titleClippedPierreTreeRow } from "~/pierre-tree-theme";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { matchShortcut } from "../core/shortcuts";
import { Tooltip } from "~/components/ui/tooltip";
import { ChevronsDownUp, ChevronsUpDown, RefreshCw, X } from "lucide-react";

const TREE_UNSAFE_CSS = `${PIERRE_TREE_UNSAFE_CSS}
  [data-file-tree-sticky-overlay-content="true"] {
    background-color: var(--background);
    box-shadow: 0 1px 0 color-mix(in srgb, currentColor 10%, transparent);
  }
`;

// Remember expanded folder paths per workspace root across drawer unmount/remount
// (e.g. toggling to Git review and back to Files).
const rememberedExpanded = new Map<string, Set<string>>();

function expandedSet(root: string) {
  let set = rememberedExpanded.get(root);
  if (!set) {
    set = new Set<string>();
    rememberedExpanded.set(root, set);
  }
  return set;
}

async function listing(id: number, directory: string) {
  const paths = await listDirectory(id, directory);
  return { paths, unloadedDirectories: paths.filter(path => path.endsWith("/")) };
}

const parentDir = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);
const canManage = (path: string) => !!path && !path.split("/").some(part => part.toLowerCase() === ".git");
const report = (detail: unknown) => window.dispatchEvent(new CustomEvent("file-error", { detail }));
type Creation = { directory: string; folder: boolean };
type Props = {
  project: Project; changes: Change[]; selected?: string; t: Translate; dispatch: Dispatch<Action>; otherGroup?: Group;
  onRenamePath?: (entry: RenamedEntry) => void;
  onTrashPath?: (path: string, isDir: boolean) => Promise<boolean>;
};

export function FileBrowserPanel({ project, changes, selected, t, dispatch, otherGroup, onRenamePath, onTrashPath }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const folders = useRef(new Set<string>());
  const expansion = useRef<AbortController | null>(null);
  async function load(path:string) {
    const result = await listing(id, path);
    for (const dir of result.unloadedDirectories) folders.current.add(dir);
    return result;
  }
  const { id, root, updates } = project;
  const resolvedTheme = useRenderedAppearance();
  const syncing = useRef(false);
  const renaming = useRef(false);
  const [creation, setCreation] = useState<Creation>();
  const createdFolder = useRef<string | undefined>(undefined);
  const loaded = useRef(new Set<string>());
  function onOpenFile(path: string, mode: "preview" | "kept") {
    dispatch({ type: "open", path, preview: mode === "preview" });
  }
  const options = {
    paths: [],
    density: "compact",
    stickyFolders: true,
    flattenEmptyDirectories: true,
    initialExpansion: "closed",
    search: false,
    fileTreeSearchMode: "hide-non-matches",
    icons: T3_PIERRE_ICONS,
    unsafeCSS: TREE_UNSAFE_CSS,
    renaming: {
      canRename: ({ path }) => !renaming.current && canManage(path),
      onRename: ({ sourcePath, destinationPath, isFolder }) => { void handleRename(sourcePath, destinationPath, isFolder); },
      onError: message => report(message.endsWith("already exists.") ? "alreadyExists" :
        message.startsWith("Name cannot") ? "invalidName" : "renameFailed"),
    },
    onSelectionChange: (selectedPaths) => {
      if (syncing.current || renaming.current) return;
      const selectedPath = selectedPaths.at(-1);
      if (selectedPath && !selectedPath.endsWith("/")) onOpenFile(selectedPath, "preview");
    },
    composition: { contextMenu: { triggerMode: "right-click" } },
  } satisfies FileTreeOptions;
  const { model } = useFileTree({
    ...options,
    onExpandedChange: (path, isExpanded) => {
      const store = expandedSet(root);
      if (isExpanded) store.add(path);
      else store.delete(path);
    },
  });
  // Search hits are partial subtrees. Never mark their ancestors as fully
  // loaded or persist temporary expansions in the lazy workspace tree.
  const { model: results } = useFileTree({ ...options, initialExpansion:"open" });
  const treeSearch = useFileTreeSearch(model);
  const [filter, setFilter] = useState("");
  const query = treeSearch.value;
  const displayed = query ? results : model;
  const [response, setResponse] = useState<Results & { query: string; error?: unknown }>();
  const current = query && response?.query === query ? response : undefined;
  const { paths, truncated } = useMemo(() => treeMatches(treeSearch.matchingPaths, current),
    [current, treeSearch.matchingPaths]);

  function filterTree(value: string) {
    setFilter(value);
    model.setSearch(value.trim() ? value : null);
    if (model.getSearchValue() !== query) setResponse(undefined);
  }

  useEffect(() => {
    if (!query) return;
    let timer: number, generation = 0, running = false;
    function schedule() {
      const request = ++generation;
      clearTimeout(timer);
      timer = window.setTimeout(async () => {
        running = true;
        try {
          const result = await searchTree(id, query);
          if (request === generation) setResponse({ ...result, query });
        } catch (error) {
          if (request === generation) setResponse({ query, error, hits:[], truncated:false });
        } finally {
          if (request === generation) running = false;
        }
      }, 120);
    }
    schedule();
    const stop = updates.subscribe(schedule);
    return () => {
      stop();
      generation++;
      clearTimeout(timer);
      if (running) void stopSearch(true);
    };
  }, [id, query, updates]);

  useLayoutEffect(() => {
    if (renaming.current) return;
    results.resetPaths(paths);
    results.setSearch(query || null);
  }, [results, paths, query]);
  // Subscribe through Pierre's selector so the compact header updates without
  // re-rendering the whole tree for unrelated model mutations.
  const expanded = useFileTreeSelector(model, value => value.getExpandedPaths().length > 0);
  const expandTitle = t(expanded ? "collapseAll" : "expandAll");
  const [error, setError] = useState<unknown>();
  const [empty, setEmpty] = useState(false);

  function replace(path: string, next: Awaited<ReturnType<typeof listing>>) {
    const previous = syncing.current;
    syncing.current = true;
    try {
      model.replaceChildren(path || null, next);
      if (path) loaded.current.add(path);
      else {
        setEmpty(!next.paths.length);
        setError(undefined);
      }
    } finally { syncing.current = previous; }
  }

  async function reload(directory: string) {
    try {
      const next = await load(directory);
      if (!directory || model.getItem(directory)) replace(directory, next);
    } catch (reason) {
      if (!directory) setError(reason);
    }
  }

  function updateFolders(path: string, next?: string) {
    for (const paths of [expandedSet(root), loaded.current, folders.current]) {
      for (const dir of [...paths]) {
        if (!dir.startsWith(path + "/")) continue;
        paths.delete(dir);
        if (next) paths.add(rewritePath(dir, path, next, true));
      }
    }
  }

  async function handleRename(source: string, destination: string, folder: boolean) {
    // Pierre moves the selection synchronously immediately after onRename.
    renaming.current = syncing.current = true;
    const tree = model.isSearchOpen() ? results : model;
    const directory = parentDir(source);
    const newName = destination.slice(destination.lastIndexOf("/") + 1);
    try {
      let entry: RenamedEntry;
      try {
        entry = await renameEntry(id, source, newName);
      } catch (err) {
        report(err === "alreadyExists" || err === "invalidName" ? err : "renameFailed");
        const original = folder ? source + "/" : source;
        const optimistic = folder ? destination + "/" : destination;
        if (tree.getItem(optimistic) && !tree.getItem(original)) tree.move(optimistic, original);
        await reload(directory);
        if (tree.getItem(original)) tree.focusPath(original);
        return;
      }
      if (entry.isDir) {
        // An inline rename updates only the tree where it was initiated.
        const from = entry.oldPath + "/", to = entry.newPath + "/";
        if (tree === results && model.getItem(from) && !model.getItem(to)) model.move(from, to);
        updateFolders(entry.oldPath, entry.newPath);
      }
      onRenamePath?.(entry);
      await reload(directory);
    } finally {
      renaming.current = syncing.current = false;
      updates.refresh();
    }
  }

  async function created(path: string, { directory, folder }: Creation) {
    createdFolder.current = folder ? path + "/" : undefined;
    setCreation(undefined);
    filterTree("");
    await reload(directory);
    updates.refresh();
    if (!folder) onOpenFile(path, "kept");
  }

  function createActions(directory: string, close: () => void) {
    return <>
      <button onClick={() => { close(); setCreation({ directory, folder:false }); }}>{t("newFile")}</button>
      <button onClick={() => { close(); setCreation({ directory, folder:true }); }}>{t("newFolder")}</button>
    </>;
  }

  useEffect(() => () => expansion.current?.abort(), []);
  async function toggleFolders() {
    expansion.current?.abort();
    filterTree("");
    if (expanded || expansion.current) {
      expansion.current = null;
      expandedSet(root).clear();
      model.setExpandedPaths([]);
      return;
    }
    const controller = new AbortController();
    expansion.current = controller;
    // The model initially knows only root children. Traverse newly discovered
    // directories in small batches, stopping immediately on collapse or unmount.
    const pending = folders.current.values();
    let visited = 0;
    try {
      while (!controller.signal.aborted) {
        const batch:string[] = [];
        // An exhausted Set iterator cannot see the children added by load().
        while (batch.length < 8 && visited < folders.current.size) {
          const entry = pending.next();
          if (entry.done) break;
          visited++;
          if (model.getItem(entry.value)) batch.push(entry.value);
        }
        if (!batch.length) break;
        await Promise.all(batch.map(async path => {
          if (model.getDirectoryLoadState(path) !== "loaded") {
            try {
              const next = await load(path);
              if (controller.signal.aborted || !model.getItem(path)) return;
              model.replaceChildren(path, next);
              loaded.current.add(path);
            } catch { /* Pierre will show the normal load error on expand. */ }
          }
          const item = model.getItem(path);
          if (item && "expand" in item) item.expand();
        }));
      }
    } finally {
      if (expansion.current === controller) expansion.current = null;
    }
  }

  useEffect(() => {
    const values: Record<string, GitStatus> = { "?": "untracked", A: "added", D: "deleted", R: "renamed" };
    const status = new Map(changes.map(change => [change.path, values[change.status] ?? "modified"]));
    const entries = Array.from(status, ([path, status]) => ({path, status}));
    model.setGitStatus(entries);
    results.setGitStatus(entries);
  }, [model, results, changes]);

  useEffect(() => {
    const loader = model.loadOnExpand(async path => {
      loaded.current.add(path);
      return load(path);
    });
    return () => loader.dispose();
  }, [model, id]);

  useEffect(() => {
    const labels = pierreTreeLabels(t);
    model.setLabels(labels);
    results.setLabels(labels);
  }, [model, results, t]);

  useEffect(() => {
    const saved = [...expandedSet(root)].sort((a, b) => a.split("/").length - b.split("/").length);
    if (!saved.length) return;
    const remaining = new Set(saved);
    let active = true;
    const restore = () => {
      if (!active || !remaining.size) return;
      for (const dir of [...remaining]) {
        const item = model.getItem(dir);
        if (!item || !("expand" in item)) continue;
        remaining.delete(dir);
        if (!item.isExpanded()) item.expand();
      }
      if (!remaining.size) active = false;
    };
    const stop = model.subscribe(() => { if (active) queueMicrotask(restore); });
    restore();
    return () => { active = false; stop(); };
  }, [model, root]);

  useEffect(() => {
    let active = true;
    const pending = new Set<string>();
    let running = false;
    async function update(batch: Batch) {
      for (const path of directories(batch, loaded.current)) pending.add(path);
      if (running) return;
      running = true;
      for (const path of pending) {
        pending.delete(path);
        if (path && !model.getItem(path)) {
          loaded.current.delete(path);
          continue;
        }
        try {
          const next = await load(path);
          if (!active) return;
          if (renaming.current || (path && !model.getItem(path))) continue;
          replace(path, next);
        } catch (reason) {
          if (active && !path) setError(reason);
        }
      }
      running = false;
    }
    void update(all);
    const stop = updates.subscribe(update);
    return () => { active = false; stop(); };
  }, [id, model, updates]);

  useEffect(() => {
    // A search result may be below several directories that have never been expanded.
    if (query || creation) return;
    const target = createdFolder.current ?? selected;
    createdFolder.current = undefined;
    let active = true;
    const reveal = () => {
      if (!active) return;
      syncing.current = true;
      try {
        for (const path of model.getSelectedPaths()) {
          if (path !== selected) model.getItem(path)?.deselect();
        }
        if (!target) { active = false; return; }
        for (let i = target.indexOf("/"); i >= 0 && i < target.length - 1; i = target.indexOf("/", i + 1)) {
          const parent = model.getItem(target.slice(0, i + 1));
          if (!parent || !("expand" in parent)) return;
          if (!parent.isExpanded()) parent.expand();
        }
        const item = model.getItem(target);
        if (item) {
          active = false;
          if (target === selected && !item.isSelected()) item.select();
          model.focusPath(target);
          model.scrollToPath(target);
        }
      } finally { syncing.current = false; }
    };
    const stop = model.subscribe(() => { if (active) queueMicrotask(reveal); });
    reveal();
    return () => { active = false; stop(); };
  }, [model, selected, query, creation]);

  const message = query
    ? paths.length ? null : !current ? t("loading") : current.error ? errorMessage(t, current.error) : t("none")
    : error ? errorMessage(t, error) : empty ? t("empty") : null;
  return <div data-allow-contextmenu className="file-browser-panel min-h-0 flex-1 flex flex-col"
    onKeyDownCapture={event => {
      const key = event.nativeEvent;
      const target = key.composedPath()[0];
      if (filter && key.key === "Escape" && !key.isComposing && key.keyCode !== 229 &&
          (target === input.current || !(target instanceof HTMLInputElement)) &&
          !document.querySelector('dialog[open], [role="menu"], .context-menu')) {
        event.preventDefault();
        event.stopPropagation();
        filterTree("");
        input.current?.focus();
        return;
      }
      if (matchShortcut(event.nativeEvent, "reader") === "find") {
        event.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    }}>
    {creation && <CreateDialog project={project} target={creation} t={t}
      close={() => setCreation(undefined)} created={path => void created(path, creation)} />}
    <div className="file-browser-toolbar" role="search">
      <Tooltip label={t("refresh")}>
        <button type="button" className="git-toolbar-button" aria-label={t("refresh")} onClick={updates.refresh}><RefreshCw /></button>
      </Tooltip>
      <input ref={input} aria-label={t("filter")} placeholder={t("filter")} value={filter}
        onChange={event => filterTree(event.target.value)} />
      {filter && <Tooltip label={t("clearSearch")}>
        <button type="button" className="git-toolbar-button" aria-label={t("clearSearch")}
          onClick={() => { filterTree(""); input.current?.focus(); }}><X /></button>
      </Tooltip>}
      {!filter && <Tooltip label={expandTitle}>
        <button type="button" className="git-toolbar-button" aria-label={expandTitle} onClick={() => void toggleFolders()}>
          {expanded ? <ChevronsDownUp /> : <ChevronsUpDown />}
        </button>
      </Tooltip>}
      <span className="sr-only" aria-live="polite">{paths.length}</span>
    </div>
    <ContextMenu.Root>
    <ContextMenu.Trigger className="min-h-0 flex-1 flex flex-col" onContextMenu={event => {
      if (event.nativeEvent.composedPath().some(node => node instanceof HTMLElement &&
        node.matches("[data-item-path], .context-menu, input"))) event.preventBaseUIHandler();
    }}>
    {message && <div className="message">{message}</div>}
    {truncated && <div className="count px-3 py-1">{t("capped")}</div>}
    <FileTree key={query ? "results" : "files"} model={displayed} aria-label={t("files")} className="min-h-0 flex-1 overflow-hidden"
      onClickCapture={(event) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.altKey ||
          event.nativeEvent.composedPath().some(node => node instanceof HTMLInputElement)
        ) {
          return;
        }
        // Pierre emits no change for its sole selected row; read before the click to avoid double opens.
        const selected = displayed.getSelectedPaths();
        const path = selected.length === 1 ? selected[0] : undefined;
        if (!path || path.endsWith("/")) return;
        const clickedSelectedRow = event.nativeEvent
          .composedPath()
          .some(
            (node) =>
              node instanceof HTMLElement && node.getAttribute("data-item-path") === path,
          );
        if (!clickedSelectedRow) return;
        onOpenFile(path, event.detail >= 2 ? "kept" : "preview");
      }}
      style={{ ...pierreTreeStyle(resolvedTheme), display: message ? "none" : "block" }}
      onPointerOver={titleClippedPierreTreeRow}
      renderContextMenu={(item, context) => {
        const isDir = item.kind === "directory";
        const target = isDir ? item.path.replace(/\/+$/, "") : item.path;
        if (!canManage(target)) return null;
        return <div className="context-menu" style={{
          top: Math.max(4, Math.min(context.anchorRect.bottom, window.innerHeight - (isDir ? 252 : 344))),
          left: Math.max(4, Math.min(context.anchorRect.left, window.innerWidth - 210)),
          maxHeight:"calc(100vh - 8px)", overflowY:"auto",
        }}>
          {createActions(isDir ? target + "/" : parentDir(target), context.close)}
          <hr />
          {!isDir && <>
            <button onClick={() => { context.close(); onOpenFile(target, "kept"); }}>{t("openInNewTab")}</button>
            {otherGroup !== undefined && <button onClick={() => { context.close(); dispatch({ type: "open", path: target, destination:{ group:otherGroup } }); }}>
              {t(otherGroup ? "openRight" : "openLeft")}
            </button>}
            <hr />
          </>}
          <button onClick={() => { context.close(); void fileAction(project, target, "relative"); }}>{t("relative")}</button>
          <button onClick={() => { context.close(); void fileAction(project, target, "path"); }}>{t("path")}</button>
          <button onClick={() => { context.close(); void fileAction(project, target, "reveal"); }}>{t("reveal")}</button>
          {project.vscode && (isDir || hasSource(target)) &&
            <button onClick={() => { context.close(); void fileAction(project, target, "vscode"); }}>{t("vscode")}</button>}
          {!isDir && canOpen(project, target) &&
            <button onClick={() => { context.close(); void fileAction(project, target, "open"); }}>{t("external")}</button>}
          <hr />
          <button onClick={() => { context.close(); displayed.startRenaming(item.path); }}>{t("rename")}<kbd>F2</kbd></button>
          <button className="context-menu-danger" onClick={() => {
            context.close();
            void onTrashPath?.(target, isDir).then(removed => { if (removed && isDir) updateFolders(target); });
          }}>{t("moveToTrash")}</button>
        </div>;
      }}
    />
    </ContextMenu.Trigger>
    <ContextMenu.Portal>
      <ContextMenu.Positioner className="z-[150]" collisionPadding={6}>
        <ContextMenu.Popup className="context-menu tab-menu" finalFocus={false}>
          <ContextMenu.Item render={<button />} onClick={() => setCreation({ directory:"", folder:false })}>{t("newFile")}</ContextMenu.Item>
          <ContextMenu.Item render={<button />} onClick={() => setCreation({ directory:"", folder:true })}>{t("newFolder")}</ContextMenu.Item>
        </ContextMenu.Popup>
      </ContextMenu.Positioner>
    </ContextMenu.Portal>
    </ContextMenu.Root>
  </div>;
}

function CreateDialog({ project, target, t, close, created }: {
  project: Project; target: Creation; t: Translate; close: () => void; created: (path: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<"alreadyExists" | "invalidName" | "createFailed">();
  const [busy, setBusy] = useState(false);
  const title = t(target.folder ? "newFolder" : "newFile");
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    input.current?.focus();
    return () => el.close();
  }, []);

  async function submit() {
    if (busy) return;
    const name = input.current!.value;
    if (!name.trim() || /[\\/]/.test(name)) {
      setError("invalidName");
      input.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const create = target.folder ? createDirectory : createFile;
      created(await create(project.id, target.directory, name));
    } catch (err) {
      setError(err === "alreadyExists" || err === "invalidName" ? err : "createFailed");
      setBusy(false);
      input.current?.select();
    }
  }

  return <dialog ref={dialog} className="jance-confirm" aria-label={title}
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <form className="entry-create" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <h2 className="jance-confirm-title">{title}</h2>
      <span className="jance-confirm-path">{project.name}/{target.directory}</span>
      <input ref={input} aria-label={t("entryNamePlaceholder")} placeholder={t("entryNamePlaceholder")}
        readOnly={busy} aria-invalid={!!error} onChange={() => setError(undefined)} />
      {error && <span role="alert" className="jance-confirm-err">{t(error)}</span>}
      <footer className="jance-confirm-actions">
        <button type="button" className="jance-btn is-outline" disabled={busy} onClick={close}>{t("cancel")}</button>
        <button type="submit" className="jance-btn is-primary" disabled={busy}>{t("create")}</button>
      </footer>
    </form>
  </dialog>;
}
