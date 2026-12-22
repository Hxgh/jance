import { useLayoutEffect, useRef, type Dispatch, type ReactNode } from "react";
import { ContextMenu } from "@base-ui/react/context-menu";
import { FileCode2, FileDiff, FileText, FileSpreadsheet, Presentation, Film, Music, Image, Workflow, Pin, X } from "lucide-react";
import { Tooltip } from "~/components/ui/tooltip";
import { previewKind } from "../viewers/filePreviewMode";
import { absolutePath, fileAction, newWindow, type Project } from "../core/bridge";
import { basename, isExternal, other, type Action, type Group, type Tab } from "../core/tabs";
import { useMessages, type Translate } from "../core/i18n";
import { useShortcuts } from "../core/shortcuts";
import { useDirtyKeys } from "../core/drafts";

type Props = { group:Group; current?: Tab; tabs: Tab[]; project?: Project; dual:boolean; dirty:boolean; canRestore:boolean; dispatch:Dispatch<Action>; onExitReview?: (group: Group) => void };

function TabActions({ tab, tabs, project, dual, canRestore, dispatch, binding }: Props & { tab:Tab; project:Project; binding: ReturnType<typeof useShortcuts> }) {
  const t = useMessages();
  const { id, group, page:{ path } } = tab;
  function command(label:Parameters<Translate>[0], run:() => void, shortcut?:string, disabled=false):ReactNode {
    return <ContextMenu.Item disabled={disabled} render={<button />} onClick={run}>
      {t(label)}{shortcut && <kbd>{shortcut}</kbd>}
    </ContextMenu.Item>;
  }
  return <ContextMenu.Portal>
    <ContextMenu.Positioner className="z-[150]" collisionPadding={6}>
      <ContextMenu.Popup className="context-menu tab-menu" finalFocus={false}>
        {command("close", () => dispatch({ type:"close", id }), binding("close"))}
        {command("others", () => dispatch({ type:"others", id }), undefined, !tabs.some(t => t !== tab && !t.pinned))}
        {command("closeRight", () => dispatch({ type:"closeRight", id }), undefined, !tabs.slice(tabs.indexOf(tab)+1).some(t => !t.pinned))}
        {command(dual ? "clearGroup" : "closeAll", () => dispatch({ type:"closeAll", id }), undefined, !tabs.some(t => !t.pinned))}
        {canRestore && command("reopen", () => dispatch({ type:"restore" }), binding("reopen"))}
        <hr />
        {tab.preview && command("keep", () => dispatch({ type:"keep", id }))}
        {command(tab.pinned ? "unpin" : "pin", () => dispatch({ type:"pin", id }))}
        {command(group ? "splitLeft" : "splitRight", () => dispatch({ type:"split", id }))}
        {(dual || tabs.length > 1) && command(group ? "moveLeft" : "moveRight", () =>
          dispatch({ type:"move", id, destination:{ group:other(group) } }))}
        <hr />
        {tab.kind === "diff" && command("showFile", () => dispatch({ type:"open", path, destination:{ group } }))}
        {!!path && !isExternal(path) && !project.file && command("relative", () => void fileAction(project, path, "relative"))}
        {command("path", () => void fileAction(project, path, "path"))}
        {command("reveal", () => void fileAction(project, path, "reveal"))}
        {tab.kind !== "diff" && command("inWindow", () => void newWindow(project.id, path || undefined))}
      </ContextMenu.Popup>
    </ContextMenu.Positioner>
  </ContextMenu.Portal>;
}

export function TabStrip(props: Props) {
  const { group, tabs, current, project, dispatch } = props;
  const t = useMessages();
  const binding = useShortcuts();
  const dirtyKeys = useDirtyKeys();
  useLayoutEffect(() => {
    if (!project) return;
    for (const tab of tabs) {
      if (tab.preview && tab.kind === "file" && dirtyKeys.has(absolutePath(project, tab.page.path))) {
        dispatch({ type:"keep", id:tab.id });
      }
    }
  }, [tabs, dirtyKeys, project, dispatch]);
  const strip = useRef<HTMLDivElement>(null);
  const focusTab = (tab:Tab) => dispatch(tab.kind === "review" ? { type:"review", group } : { type:"focus", id:tab.id });
  useLayoutEffect(() => {
    const el = strip.current!;
    const reveal = () => el.querySelector(".active")?.scrollIntoView({ inline:"nearest", block:"nearest" });
    reveal();
    const resize = new ResizeObserver(reveal);
    resize.observe(el);
    return () => resize.disconnect();
  }, [current?.id, current?.pinned, tabs.length]);
  return <div ref={strip} className="tabstrip" data-interactive data-tauri-drag-region role="tablist"
    aria-label={t(group ? "rightGroup" : "leftGroup")}
    onWheel={e => { if (!e.deltaX && !e.ctrlKey) e.currentTarget.scrollLeft += e.deltaY; }}>
    {project && tabs.map((tab, index) => {
      const { id, page:{ path } } = tab;
      const move = (step:number) => {
        const next = tabs[(index + step + tabs.length) % tabs.length];
        focusTab(next);
        strip.current?.querySelectorAll<HTMLElement>('[role=tab]')[tabs.indexOf(next)]?.focus();
      };
      if (tab.kind === "review") return <Tooltip key="review" label={t("review") + " · " + binding("git")}>
        <button className={"tab review-tab" + (current === tab ? " active" : "")}
          role="tab" aria-selected={current === tab} tabIndex={!current || current === tab ? 0 : -1}
          onClick={() => current === tab ? (props.onExitReview ? props.onExitReview(group) : dispatch({ type:"exitReview", group })) : focusTab(tab)}
          onKeyDown={event => {
            if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
              event.preventDefault();
              move(event.key === "ArrowLeft" ? -1 : 1);
            }
          }}>
          <FileDiff />{t("review")}{props.dirty && <span className="dirty-dot" aria-label={t("changes")} />}
        </button>
      </Tooltip>;
      const full = absolutePath(project, path);
      const unsaved = tab.kind === "file" && dirtyKeys.has(full);
      const type = previewKind(path);
      const Icon = type === "xlsx" || type === "csv" || type === "tsv" ? FileSpreadsheet
        : type === "video" ? Film : type === "audio" ? Music : type === "mermaid" ? Workflow
        : type === "image" || type === "svg" ? Image : type === "pptx" ? Presentation
        : type === "text" || type === "json" ? FileCode2 : FileText;
      const same = tabs.some(t => t.page.path !== path && basename(t.page.path) === basename(path));
      const suffix = same ? " · " + basename(path.slice(0, -basename(path).length - 1)) : "";
      const scope = tab.kind === "diff" ? (tab.scope ? (tab.scope.kind === "commit" ?
        tab.scope.reference.slice(0,7) : tab.scope.reference) : t(tab.staged ? "staged" : "unstaged")) + " · " : "";
      const label = scope + (basename(path) || project.name) + suffix;
      const focus = () => dispatch({ type:"focus", id });
      const close = () => dispatch({ type:"close", id });
      return <ContextMenu.Root key={id}>
        <Tooltip label={full}>
          <ContextMenu.Trigger data-allow-contextmenu role="tab" aria-label={label} aria-description={unsaved ? full + " · " + t("unsaved") : full}
            aria-selected={tab === current} tabIndex={tab === current ? 0 : -1} data-tab-id={id}
            className={"tab" + (tab === current ? " active" : "") + (tab.pinned ? " pinned" : "")}
            onClick={focus} onDoubleClick={() => dispatch({ type:"keep", id })}
            onAuxClick={e => { if (e.button === 1) close(); }}
            onKeyDown={e => {
              if (e.target !== e.currentTarget) return;
              if (e.key === "Enter" || e.key === " ") focus();
              else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                move(e.key === "ArrowLeft" ? -1 : 1);
              } else return;
              e.preventDefault();
            }}>
            {tab.pinned ? <Pin /> : tab.kind === "diff" ? <FileDiff /> : <Icon />}
            <span className="tab-label" style={{ fontStyle:tab.preview ? "italic" : undefined }}>{label}</span>
            <button className="tab-close" data-unsaved={unsaved || undefined} aria-label={t("close")} tabIndex={-1}
              onClick={e => { e.stopPropagation(); close(); }}><X /></button>
          </ContextMenu.Trigger>
        </Tooltip>
        <TabActions {...props} project={project} tab={tab} binding={binding} />
      </ContextMenu.Root>;
    })}
  </div>;
}
