import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, File, FolderTree, ListTree, Minus, Plus, RotateCcw } from "lucide-react";
import { FileTree, useFileTree, useFileTreeSelector } from "@pierre/trees/react";
import { Tooltip } from "~/components/ui/tooltip";
import type { Change, DiffFile } from "../core/bridge";
import { pierreTreeLabels, useMessages } from "../core/i18n";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { T3_PIERRE_ICONS } from "~/pierre-icons";
import { PIERRE_TREE_UNSAFE_CSS, pierreTreeStyle, titleClippedPierreTreeRow } from "~/pierre-tree-theme";
import { buildDiffFileTreeRows, diffItemId } from "./diffFileTree.logic";
import { GitCommitDock, type GitActions } from "./GitCommitDock";

const DIFF_TREE_UNSAFE_CSS = `${PIERRE_TREE_UNSAFE_CSS}
  [data-file-tree-sticky-overlay-content="true"] {
    background-color: var(--background);
    box-shadow: 0 1px 0 color-mix(in srgb, currentColor 10%, transparent);
  }
  [data-item-section="decoration"] {
    font-family: var(--font-mono);
    font-size: 10.5px;
    font-variant-numeric: tabular-nums;
    padding-left: 6px;
  }
`;

export function PierreDiffFileTree({ changes, files, onSelect, onOpen, onDiff, onStage, onDiscard, blocked, headerTitle, headerActions }: {
  changes:readonly Change[]; files?:readonly DiffFile[]; onSelect:(path:string, staged?:boolean) => void;
  onOpen?:(path:string) => void; onDiff:(file:Change) => void;
  onStage?:(file:Change) => void; onDiscard?:(file:Change) => void; blocked?:boolean;
  headerTitle?:string; headerActions?:ReactNode;
}) {
  const t = useMessages();
  const appearance = useRenderedAppearance();
  const rows = useMemo(() => buildDiffFileTreeRows(changes), [changes]);
  const paths = rows.filter(row => row.change).map(row => row.path);
  const statsByPath = useMemo(() => {
    const map = new Map<string, { additions:number; deletions:number }>();
    for (const file of files ?? []) {
      if (file.error || !file.patch || (file.additions === 0 && file.deletions === 0)) continue;
      const prev = map.get(file.path);
      map.set(file.path, {
        additions: (prev?.additions ?? 0) + file.additions,
        deletions: (prev?.deletions ?? 0) + file.deletions,
      });
    }
    return map;
  }, [files]);
  const statsRef = useRef(statsByPath);
  statsRef.current = statsByPath;
  const select = useRef(onSelect);
  select.current = onSelect;
  const { model } = useFileTree({
    paths:[], initialExpansion:"open", density:"compact", stickyFolders:true, search:false,
    icons:T3_PIERRE_ICONS, unsafeCSS:DIFF_TREE_UNSAFE_CSS,
    composition:{ contextMenu:{ triggerMode:"right-click" } },
    renderRowDecoration: ({ item }) => {
      if (item.kind !== "file") return null;
      const stat = statsRef.current.get(item.path);
      if (!stat) return null;
      const parts = [
        ...(stat.additions > 0 ? [{ text: `+${stat.additions}`, color: "var(--diff-addition-foreground)" }] : []),
        ...(stat.additions > 0 && stat.deletions > 0 ? [{ text: " " }] : []),
        ...(stat.deletions > 0 ? [{ text: `−${stat.deletions}`, color: "var(--diff-deletion-foreground)" }] : []),
      ];
      return { text: parts.map(part => part.text).join(""), parts };
    },
    onSelectionChange: selected => {
      const path = selected.at(-1);
      if (path && !path.endsWith("/")) select.current(path);
    },
  });
  const expanded = useFileTreeSelector(model, value => value.getExpandedPaths().length > 0);
  const title = t(expanded ? "collapseAll" : "expandAll");
  const previous = useRef<string[]>([]);
  useEffect(() => {
    model.setLabels(pierreTreeLabels(t));
  }, [model, t]);
  useEffect(() => {
    if (paths.length !== previous.current.length || paths.some((path, i) => previous.current[i] !== path)) {
      model.resetPaths(paths);
      previous.current = paths;
    }
    model.setGitStatus(rows.flatMap(({change}) => change ? [{
      path:change.path, status:change.status === "?" ? "untracked" as const : change.status === "A" ? "added" as const
        : change.status === "D" ? "deleted" as const : "modified" as const,
    }] : []));
  }, [model, rows, statsByPath]);

  return <div className="file-browser-panel min-h-0 flex-1 flex flex-col" data-allow-contextmenu
    onContextMenu={event => event.preventDefault()}>
    <div className="file-browser-toolbar">
      <span>{headerTitle ?? t("files")}</span> <span className="count">{paths.length}</span>
      <div className="git-toolbar-actions">
        {headerActions}
        <Tooltip label={title}>
          <button type="button" className="git-toolbar-button" aria-label={title}
            onClick={() => model.setExpandedPaths(expanded ? [] : rows.filter(row => !row.change).map(row => row.path))}>
            {expanded ? <ChevronsDownUp /> : <ChevronsUpDown />}
          </button>
        </Tooltip>
      </div>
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
        const stageable = onStage ? files.filter(file => file.status !== "U") : [];
        const discardable = onDiscard ? files.filter(file => !file.staged && file.status !== "U") : [];
        return <div className="context-menu" style={{
          top:Math.min(context.anchorRect.bottom, window.innerHeight - 210),
          left:Math.min(context.anchorRect.left, window.innerWidth - 210),
        }}>
          <button onClick={() => { context.close(); onSelect(item.path); }}>{t("review")}</button>
          {files.filter(file => file.status !== "?" && file.status !== "U").map(file =>
            <button key={String(file.staged)} onClick={() => { context.close(); onDiff(file); }}>
              {t("diff")}{files.length > 1 && " · " + t(file.staged ? "staged" : "unstaged")}
            </button>)}
          {onOpen && files.some(file => file.status !== "D") &&
            <button onClick={() => { context.close(); onOpen(item.path); }}>{t("showFile")}</button>}
          {(stageable.length > 0 || discardable.length > 0) && <hr />}
          {stageable.map(file =>
            <button key={"stage:" + String(file.staged)} disabled={blocked}
              onClick={() => { context.close(); onStage?.(file); }}>
              {t(file.staged ? "unstage" : "stage")}
            </button>)}
          {discardable.map(file =>
            <button key="discard" className="context-menu-danger" disabled={blocked}
              onClick={() => { context.close(); onDiscard?.(file); }}>
              {t("discard")}
            </button>)}
        </div>;
      }}/>
  </div>;
}

function splitPath(path:string) {
  const index = path.lastIndexOf("/");
  return index >= 0 ? { name:path.slice(index + 1), dir:path.slice(0, index) } : { name:path, dir:"" };
}

type GroupKey = "conflicts" | "staged" | "unstaged";

export function GitReviewDrawer({ changes, files, actions, onSelect, onOpen, onDiff }: {
  changes:readonly Change[]; files:readonly DiffFile[]; actions:GitActions;
  onSelect:(path:string, staged?:boolean) => void;
  onOpen:(path:string) => void; onDiff:(file:Change) => void;
}) {
  const t = useMessages();
  const { drawerMode, setDrawerMode, indexBlocked, perform, conflicts, staged, unstaged } = actions;
  const [closedGroups, setClosedGroups] = useState<ReadonlySet<GroupKey>>(() => new Set());
  const [menu, setMenu] = useState<{ file:Change; x:number; y:number }>();
  const statsById = useMemo(() => {
    const map = new Map<string, { additions:number; deletions:number }>();
    for (const file of files) {
      if (!file.error && file.patch && (file.additions > 0 || file.deletions > 0)) {
        map.set(diffItemId(file), { additions:file.additions, deletions:file.deletions });
      }
    }
    return map;
  }, [files]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(undefined);
    const keydown = (event:KeyboardEvent) => { if (event.key === "Escape") close(); };
    const pointer = (event:PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".git-list-menu")) close();
    };
    window.addEventListener("pointerdown", pointer, true);
    window.addEventListener("keydown", keydown);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("pointerdown", pointer, true);
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [menu]);

  const toggleGroup = (key:GroupKey) => setClosedGroups(old => {
    const next = new Set(old);
    if (!next.delete(key)) next.add(key);
    return next;
  });

  const nextMode = drawerMode === "list" ? "tree" : "list";
  const toggleLabel = t(nextMode === "tree" ? "treeView" : "groupedView");
  const viewToggle = <Tooltip label={toggleLabel}>
    <button type="button" className="git-toolbar-button" aria-label={toggleLabel}
      onClick={() => setDrawerMode(nextMode)}>
      {nextMode === "tree" ? <FolderTree /> : <ListTree />}
    </button>
  </Tooltip>;

  const groups: { key:GroupKey; label:string; items:Change[]; bulk?:{ label:string; op:"stage" | "unstage"; icon:typeof Plus } }[] = [
    ...(conflicts.length ? [{ key:"conflicts" as const, label:t("conflicts"), items:conflicts }] : []),
    ...(staged.length ? [{ key:"staged" as const, label:t("staged"), items:staged,
      bulk:{ label:t("unstageAll"), op:"unstage" as const, icon:Minus } }] : []),
    ...(unstaged.length ? [{ key:"unstaged" as const, label:t("unstaged"), items:unstaged,
      bulk:{ label:t("stageAll"), op:"stage" as const, icon:Plus } }] : []),
  ];

  const canDiscard = !!actions.info?.atRoot;

  return <div className="git-changes-panel min-h-0 flex-1 flex flex-col" data-allow-contextmenu
    onContextMenu={event => {
      if (!(event.target instanceof HTMLTextAreaElement)) event.preventDefault();
    }}>
    {drawerMode === "tree" ? (
      <PierreDiffFileTree changes={changes} files={files} onSelect={onSelect} onOpen={onOpen} onDiff={onDiff}
        onStage={file => void perform(file.staged ? "unstage" : "stage", [file])}
        onDiscard={canDiscard ? file => void perform("discard", [file]) : undefined}
        blocked={indexBlocked} headerTitle={t("changes")} headerActions={viewToggle} />
    ) : (
      <div className="file-browser-panel min-h-0 flex-1 flex flex-col">
        <div className="file-browser-toolbar">
          <span>{t("changes")}</span> <span className="count">{changes.length}</span>
          <div className="git-toolbar-actions">{viewToggle}</div>
        </div>
        <div className="git-changes-scroll scroll-view">
          {!changes.length ? <div className="message small">{t("clean")}</div> : groups.map(group => {
            const folded = closedGroups.has(group.key);
            const BulkIcon = group.bulk?.icon;
            return <section key={group.key} className="git-group">
              <div className="git-group-header">
                <button type="button" className="git-group-toggle" aria-expanded={!folded}
                  onClick={() => toggleGroup(group.key)}>
                  {folded ? <ChevronRight /> : <ChevronDown />}
                  <span className="git-group-label">{group.label}</span>
                  <span className="count">{group.items.length}</span>
                </button>
                {(group.bulk || (group.key === "unstaged" && canDiscard)) && <div className="git-group-actions">
                  {group.key === "unstaged" && canDiscard && <Tooltip label={t("discardAll")}>
                    <button type="button" className="git-group-action git-discard-action" aria-label={t("discardAll")}
                      disabled={indexBlocked} onClick={() => void perform("discard", group.items)}>
                      <RotateCcw />
                    </button>
                  </Tooltip>}
                  {group.bulk && BulkIcon && <Tooltip label={group.bulk.label}>
                    <button type="button" className="git-group-action" aria-label={group.bulk.label}
                      disabled={indexBlocked} onClick={() => void perform(group.bulk!.op, group.items)}>
                      <BulkIcon />
                    </button>
                  </Tooltip>}
                </div>}
              </div>
              {!folded && <div className="git-group-items" role="list">
                {group.items.map(file => {
                  const id = diffItemId(file);
                  const { name, dir } = splitPath(file.path);
                  const stats = statsById.get(id);
                  const rowAction = file.status !== "U" ? (file.staged ? "unstage" : "stage") : null;
                  const rowLabel = rowAction ? t(rowAction) : "";
                  const rowDiscardable = canDiscard && !file.staged && file.status !== "U";
                  return <div key={id} className="git-change-row" role="listitem"
                    onContextMenu={event => {
                      event.preventDefault();
                      setMenu({
                        file,
                        x:Math.min(event.clientX, window.innerWidth - 196),
                        y:Math.min(event.clientY, window.innerHeight - 190),
                      });
                    }}>
                    <button type="button" className="git-change-main" title={file.path}
                      onClick={() => onSelect(file.path, file.staged)}>
                      <File className="git-change-icon" />
                      <span className="git-change-text">
                        <span className="git-change-name">{name}</span>
                        {dir && <span className="git-change-dir">{dir}</span>}
                      </span>
                      {stats && <span className="git-change-stats stats">
                        <span className="added">+{stats.additions}</span>{" "}
                        <span className="removed">−{stats.deletions}</span>
                      </span>}
                      <span className="status" data-status={file.status}>{file.status}</span>
                    </button>
                    {(rowAction || rowDiscardable) && <div className="git-change-actions">
                      {rowDiscardable && <Tooltip label={t("discard")}>
                        <button type="button" className="git-change-action git-discard-action"
                          aria-label={t("discard") + " · " + file.path}
                          disabled={indexBlocked} onClick={() => void perform("discard", [file])}>
                          <RotateCcw />
                        </button>
                      </Tooltip>}
                      {rowAction && <Tooltip label={rowLabel}>
                        <button type="button" className="git-change-action" aria-label={rowLabel + " · " + file.path}
                          disabled={indexBlocked} onClick={() => void perform(rowAction, [file])}>
                          {file.staged ? <Minus /> : <Plus />}
                        </button>
                      </Tooltip>}
                    </div>}
                  </div>;
                })}
              </div>}
            </section>;
          })}
        </div>
      </div>
    )}
    <GitCommitDock actions={actions} />
    {menu && <div className="context-menu git-list-menu" style={{ top:menu.y, left:menu.x }}>
      <button type="button" onClick={() => { setMenu(undefined); onSelect(menu.file.path, menu.file.staged); }}>
        {t("review")}
      </button>
      {menu.file.status !== "?" && menu.file.status !== "U" &&
        <button type="button" onClick={() => { setMenu(undefined); onDiff(menu.file); }}>
          {t("diff")}
        </button>}
      {menu.file.status !== "D" &&
        <button type="button" onClick={() => { setMenu(undefined); onOpen(menu.file.path); }}>
          {t("showFile")}
        </button>}
      {menu.file.status !== "U" && <>
        <hr />
        <button type="button" disabled={indexBlocked}
          onClick={() => {
            const target = menu.file;
            setMenu(undefined);
            void perform(target.staged ? "unstage" : "stage", [target]);
          }}>
          {t(menu.file.staged ? "unstage" : "stage")}
        </button>
        {!menu.file.staged && canDiscard &&
          <button type="button" className="context-menu-danger" disabled={indexBlocked}
            onClick={() => {
              const target = menu.file;
              setMenu(undefined);
              void perform("discard", [target]);
            }}>
            {t("discard")}
          </button>}
      </>}
    </div>}
  </div>;
}
