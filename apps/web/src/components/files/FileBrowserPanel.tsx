import { useEffect, useRef, useState, type Dispatch } from "react";
import { all, directories, type Batch } from "~/jance/updates";
import { hasSource } from "./filePreviewMode";
import { FileTree, useFileTree } from "@pierre/trees/react";
import { canOpen, listDirectory, fileAction, type Change, type Project } from "~/jance/bridge";
import type { GitStatus } from "@pierre/trees";
import { errorMessage, type Translate } from "~/jance/i18n";
import type { Action, Group } from "~/jance/tabs";

import { T3_PIERRE_ICONS } from "~/pierre-icons";
import { PIERRE_TREE_UNSAFE_CSS, pierreTreeStyle, titleClippedPierreTreeRow } from "~/pierre-tree-theme";
import { useRenderedAppearance } from "~/hooks/useTheme";

async function listing(id: number, directory: string) {
  const paths = await listDirectory(id, directory);
  return { paths, unloadedDirectories: paths.filter(path => path.endsWith("/")) };
}

type Props = { project: Project; changes: Change[]; selected?: string; t: Translate; dispatch: Dispatch<Action>; otherGroup?: Group };

export function FileBrowserPanel({ project, changes, selected, t, dispatch, otherGroup }: Props) {
  const { id, updates } = project;
  const resolvedTheme = useRenderedAppearance();
  const syncing = useRef(false);
  const loaded = useRef(new Set<string>());
  function onOpenFile(path: string, mode: "preview" | "kept") {
    dispatch({ type: "open", path, preview: mode === "preview" });
  }
  const { model } = useFileTree({
    paths: [],
    density: "compact",
    flattenEmptyDirectories: true,
    initialExpansion: "closed",
    search: false,
    icons: T3_PIERRE_ICONS,
    unsafeCSS: PIERRE_TREE_UNSAFE_CSS,
    onSelectionChange: (selectedPaths) => {
      if (syncing.current) return;
      const selectedPath = selectedPaths.at(-1);
      if (selectedPath && !selectedPath.endsWith("/")) onOpenFile(selectedPath, "preview");
    },
    composition: { contextMenu: { triggerMode: "right-click" } },
  });
  const [error, setError] = useState<unknown>();
  const [empty, setEmpty] = useState(false);

  useEffect(() => {
    const values: Record<string, GitStatus> = { "?": "untracked", A: "added", D: "deleted", R: "renamed" };
    const status = new Map(changes.map(change => [change.path, values[change.status] ?? "modified"]));
    model.setGitStatus(Array.from(status, ([path, status]) => ({path, status})));
  }, [model, changes]);

  useEffect(() => {
    const loader = model.loadOnExpand(async path => {
      loaded.current.add(path);
      return listing(id, path);
    });
    return () => loader.dispose();
  }, [model, id]);

  useEffect(() => {
    model.setLabels({ folderLoading: t("loading"), folderLoadError: t("read") });
  }, [model, t]);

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
          const next = await listing(id, path);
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

  return <>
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
      renderContextMenu={(item, context) => item.kind === "file" &&
        <div className="context-menu" style={{
          top: Math.min(context.anchorRect.bottom, window.innerHeight - 210),
          left: Math.min(context.anchorRect.left, window.innerWidth - 210),
        }}>
          <button onClick={() => { context.close(); onOpenFile(item.path, "kept"); }}>{t("keep")}</button>
          {otherGroup !== undefined && <button onClick={() => { context.close(); dispatch({ type: "open", path: item.path, destination:{ group:otherGroup } }); }}>
            {t(otherGroup ? "openRight" : "openLeft")}
          </button>}
          {project.vscode && hasSource(item.path) && <button onClick={() => { context.close(); void fileAction(project, item.path, "vscode"); }}>{t("vscode")}</button>}
          {(["relative", "path", "reveal", "open"] as const).map(key => (key !== "open" || canOpen(project, item.path)) &&
            <button key={key} onClick={() => { context.close(); void fileAction(project, item.path, key); }}>
              {t(key === "open" ? "external" : key)}
            </button>)}
        </div>}
    />
  </>;
}
