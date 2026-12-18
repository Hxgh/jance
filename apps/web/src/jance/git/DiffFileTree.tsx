import { useEffect, useMemo, useRef } from "react";
import { ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { FileTree, useFileTree, useFileTreeSelector } from "@pierre/trees/react";
import type { Change } from "../core/bridge";
import { useMessages } from "../core/i18n";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { T3_PIERRE_ICONS } from "~/pierre-icons";
import { PIERRE_TREE_UNSAFE_CSS, pierreTreeStyle, titleClippedPierreTreeRow } from "~/pierre-tree-theme";
import { buildDiffFileTreeRows } from "./diffFileTree.logic";

export function PierreDiffFileTree({ changes, onSelect, onOpen, onDiff }: {
  changes:readonly Change[]; onSelect:(path:string) => void;
  onOpen?:(path:string) => void; onDiff:(file:Change) => void;
}) {
  const t = useMessages();
  const appearance = useRenderedAppearance();
  const rows = useMemo(() => buildDiffFileTreeRows(changes), [changes]);
  const paths = rows.filter(row => row.change).map(row => row.path);
  const select = useRef(onSelect);
  select.current = onSelect;
  const { model } = useFileTree({
    paths:[], initialExpansion:"open", density:"compact", search:false,
    icons:T3_PIERRE_ICONS, unsafeCSS:PIERRE_TREE_UNSAFE_CSS,
    composition:{ contextMenu:{ triggerMode:"right-click" } },
    onSelectionChange: selected => {
      const path = selected.at(-1);
      if (path && !path.endsWith("/")) select.current(path);
    },
  });
  const expanded = useFileTreeSelector(model, value => value.getExpandedPaths().length > 0);
  const title = t(expanded ? "collapseAll" : "expandAll");
  const previous = useRef<string[]>([]);
  useEffect(() => {
    if (paths.length !== previous.current.length || paths.some((path, i) => previous.current[i] !== path)) {
      model.resetPaths(paths);
      previous.current = paths;
    }
    model.setGitStatus(rows.flatMap(({change}) => change ? [{
      path:change.path, status:change.status === "?" ? "untracked" as const : change.status === "A" ? "added" as const
        : change.status === "D" ? "deleted" as const : "modified" as const,
    }] : []));
  }, [model, rows]);

  return <div className="file-browser-panel min-h-0 flex-1 flex flex-col" data-allow-contextmenu
    onContextMenu={event => event.preventDefault()}>
    <div className="file-browser-toolbar">
      {t("files")} <span className="count">{paths.length}</span>
      <button className="git-toolbar-button ml-auto" aria-label={title} title={title}
        onClick={() => model.setExpandedPaths(expanded ? [] : rows.filter(row => !row.change).map(row => row.path))}>
        {expanded ? <ChevronsDownUp /> : <ChevronsUpDown />}
      </button>
    </div>
    <FileTree model={model} aria-label={t("review")} className="min-h-0 flex-1 overflow-hidden"
      style={pierreTreeStyle(appearance)} onPointerOver={titleClippedPierreTreeRow}
      onClickCapture={event => {
        const path = model.getSelectedPaths().at(-1);
        if (path && !path.endsWith("/") && event.nativeEvent.composedPath().some(node =>
          node instanceof HTMLElement && node.dataset.itemPath === path)) onSelect(path);
      }}
      renderContextMenu={(item, context) => {
        const files = changes.filter(file => file.path === item.path);
        if (!files.length) return null;
        return <div className="context-menu" style={{
          top:Math.min(context.anchorRect.bottom, window.innerHeight - 114),
          left:Math.min(context.anchorRect.left, window.innerWidth - 210),
        }}>
          <button onClick={() => { context.close(); onSelect(item.path); }}>{t("review")}</button>
          {files.filter(file => file.status !== "?" && file.status !== "U").map(file =>
            <button key={String(file.staged)} onClick={() => { context.close(); onDiff(file); }}>
              {t("diff")}{files.length > 1 && " · " + t(file.staged ? "staged" : "unstaged")}
            </button>)}
          {onOpen && files.some(file => file.status !== "D") &&
            <button onClick={() => { context.close(); onOpen(item.path); }}>{t("showFile")}</button>}
        </div>;
      }}/>
  </div>;
}
