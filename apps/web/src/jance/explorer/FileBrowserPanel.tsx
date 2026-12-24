import { useEffect, useRef, useState, type Dispatch } from "react";
import { all, directories, type Batch } from "../core/updates";
import { hasSource } from "../viewers/filePreviewMode";
import { FileTree, useFileTree, useFileTreeSearch, useFileTreeSelector } from "@pierre/trees/react";
import { canOpen, listDirectory, fileAction, type Change, type Project } from "../core/bridge";
import type { GitStatus } from "@pierre/trees";
import { errorMessage, pierreTreeLabels, type Translate } from "../core/i18n";
import type { Action, Group } from "../core/tabs";

import { T3_PIERRE_ICONS } from "~/pierre-icons";
import { PIERRE_TREE_UNSAFE_CSS, pierreTreeStyle, titleClippedPierreTreeRow } from "~/pierre-tree-theme";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { useShortcuts } from "../core/shortcuts";
import { Tooltip } from "~/components/ui/tooltip";
import { ChevronsDownUp, ChevronsUpDown, RefreshCw, Search, X } from "lucide-react";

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

type Props = { search:() => void; project: Project; changes: Change[]; selected?: string; t: Translate; dispatch: Dispatch<Action>; otherGroup?: Group };

export function FileBrowserPanel({ search, project, changes, selected, t, dispatch, otherGroup }: Props) {
  const shortcut = useShortcuts();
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
  const loaded = useRef(new Set<string>());
  function onOpenFile(path: string, mode: "preview" | "kept") {
    dispatch({ type: "open", path, preview: mode === "preview" });
  }
  const { model } = useFileTree({
    paths: [],
    density: "compact",
    stickyFolders: true,
    flattenEmptyDirectories: true,
    initialExpansion: "closed",
    search: false,
    fileTreeSearchMode: "hide-non-matches",
    icons: T3_PIERRE_ICONS,
    unsafeCSS: TREE_UNSAFE_CSS,
    onExpandedChange: (path, isExpanded) => {
      const store = expandedSet(root);
      if (isExpanded) store.add(path);
      else store.delete(path);
    },
    onSelectionChange: (selectedPaths) => {
      if (syncing.current) return;
      const selectedPath = selectedPaths.at(-1);
      if (selectedPath && !selectedPath.endsWith("/")) onOpenFile(selectedPath, "preview");
    },
    composition: { contextMenu: { triggerMode: "right-click" } },
  });
  const treeSearch = useFileTreeSearch(model);
  // Subscribe through Pierre's selector so the compact header updates without
  // re-rendering the whole tree for unrelated model mutations.
  const expanded = useFileTreeSelector(model, value => value.getExpandedPaths().length > 0);
  const expandTitle = t(expanded ? "collapseAll" : "expandAll");
  const [error, setError] = useState<unknown>();
  const [empty, setEmpty] = useState(false);

  useEffect(() => () => expansion.current?.abort(), []);
  async function toggleFolders() {
    expansion.current?.abort();
    treeSearch.close();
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
    model.setGitStatus(Array.from(status, ([path, status]) => ({path, status})));
  }, [model, changes]);

  useEffect(() => {
    const loader = model.loadOnExpand(async path => {
      loaded.current.add(path);
      return load(path);
    });
    return () => loader.dispose();
  }, [model, id]);

  useEffect(() => {
    model.setLabels(pierreTreeLabels(t));
  }, [model, t]);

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
          if (path && !model.getItem(path)) continue;
          syncing.current = true;
          model.replaceChildren(path || null, next);
          if (!path) {
            setEmpty(!next.paths.length);
            setError(undefined);
          }
        } catch (reason) {
          if (active && !path) setError(reason);
        } finally {
          syncing.current = false;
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
    let active = true;
    const reveal = () => {
      if (!active) return;
      syncing.current = true;
      try {
        for (const path of model.getSelectedPaths()) {
          if (path !== selected) model.getItem(path)?.deselect();
        }
        if (!selected) { active = false; return; }
        for (let i = selected.indexOf("/"); i >= 0; i = selected.indexOf("/", i + 1)) {
          const parent = model.getItem(selected.slice(0, i + 1));
          if (!parent || !("expand" in parent)) return;
          if (!parent.isExpanded()) parent.expand();
        }
        const item = model.getItem(selected);
        if (item) {
          active = false;
          if (!item.isSelected()) item.select();
          model.focusPath(selected);
          model.scrollToPath(selected);
        }
      } finally { syncing.current = false; }
    };
    const stop = model.subscribe(() => { if (active) queueMicrotask(reveal); });
    reveal();
    return () => { active = false; stop(); };
  }, [model, selected]);

  return <div data-allow-contextmenu onContextMenu={event => {
    if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
  }} className="file-browser-panel min-h-0 flex-1 flex flex-col">
    <div className="file-browser-toolbar" role="search">
      <Tooltip label={t("refresh")}>
        <button type="button" className="git-toolbar-button" aria-label={t("refresh")} onClick={updates.refresh}><RefreshCw /></button>
      </Tooltip>
      <input aria-label={t("filter")} placeholder={t("filter")} value={treeSearch.value}
        onFocus={() => { if (!treeSearch.isOpen) treeSearch.open(); }}
        onChange={event => treeSearch.setValue(event.target.value)} />
      {treeSearch.value && <Tooltip label={t("close")}>
        <button type="button" className="git-toolbar-button" aria-label={t("close")} onClick={() => treeSearch.setValue(null)}><X /></button>
      </Tooltip>}
      <Tooltip label={t("search") + " · " + shortcut("search")}>
        <button type="button" className="git-toolbar-button" aria-label={t("search")} onClick={search}><Search /></button>
      </Tooltip>
      <Tooltip label={expandTitle}>
        <button type="button" className="git-toolbar-button" aria-label={expandTitle} onClick={() => void toggleFolders()}>
          {expanded ? <ChevronsDownUp /> : <ChevronsUpDown />}
        </button>
      </Tooltip>
      <span className="sr-only" aria-live="polite">{treeSearch.matchingPaths.length}</span>
    </div>
    {(error || empty) ? <div className="message">{error ? errorMessage(t, error) : t("empty")}</div> : null}
    <FileTree model={model} aria-label={t("files")} className="min-h-0 flex-1 overflow-hidden"
      onClickCapture={(event) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return;
        }
        // Pierre emits no change for its sole selected row; read before the click to avoid double opens.
        const selected = model.getSelectedPaths();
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
      style={{ ...pierreTreeStyle(resolvedTheme), display: error || empty ? "none" : "block" }}
      onPointerOver={titleClippedPierreTreeRow}
      renderContextMenu={(item, context) => {
        const isDir = item.kind === "directory";
        const target = isDir ? item.path.replace(/\/+$/, "") : item.path;
        if (!target) return null;
        return <div className="context-menu" style={{
          top: Math.min(context.anchorRect.bottom, window.innerHeight - (isDir ? 136 : 230)),
          left: Math.min(context.anchorRect.left, window.innerWidth - 210),
        }}>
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
        </div>;
      }}
    />
  </div>;
}
