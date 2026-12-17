import { useLayoutEffect, useRef, type Dispatch, type ReactNode } from "react";
import { ContextMenu } from "@base-ui/react/context-menu";
import { FileCode2, FileDiff, FileText, FileSpreadsheet, Presentation, FolderOpen, Film, Music, Image, Workflow, Pin, X } from "lucide-react";
import { Tooltip } from "~/components/ui/tooltip";
import { hasSource, previewKind } from "~/components/files/filePreviewMode";
import { absolutePath, canOpen, fileAction, newWindow, type Project } from "./bridge";
import { basename, isExternal, other, type Action, type Group, type Tab } from "./tabs";
import { useMessages, type Translate } from "./i18n";

type Props = { group:Group; current?: Tab; tabs: Tab[]; project?: Project; dual:boolean; canRestore:boolean; dispatch:Dispatch<Action> };

function TabActions({ tab, tabs, project, dual, canRestore, dispatch }: Props & { tab:Tab; project:Project }) {
  const t = useMessages();
  const { id, group, page:{ path } } = tab;
  const mod = /Mac/.test(navigator.platform) ? "⌘" : "Ctrl+";
  function command(label:Parameters<Translate>[0], run:() => void, shortcut?:string, disabled=false):ReactNode {
    return <ContextMenu.Item disabled={disabled} render={<button />} onClick={run}>
      {t(label)}{shortcut && <kbd>{shortcut}</kbd>}
    </ContextMenu.Item>;
  }
  return <ContextMenu.Portal>
    <ContextMenu.Positioner className="z-[150]" collisionPadding={6}>
      <ContextMenu.Popup className="context-menu tab-menu" finalFocus={false}>
        {command("close", () => dispatch({ type:"close", id }), mod + "W")}
        {command("others", () => dispatch({ type:"others", id }), undefined, !tabs.some(t => t !== tab && !t.pinned))}
        {command("closeRight", () => dispatch({ type:"closeRight", id }), undefined, !tabs.slice(tabs.indexOf(tab)+1).some(t => !t.pinned))}
        {command(dual ? "clearGroup" : "closeAll", () => dispatch({ type:"closeAll", id }), undefined, !tabs.some(t => !t.pinned))}
        {canRestore && command("reopen", () => dispatch({ type:"restore" }), mod + (mod === "⌘" ? "⇧T" : "Shift+T"))}
        <hr />
        {tab.preview && command("keep", () => dispatch({ type:"keep", id }))}
        {command(tab.pinned ? "unpin" : "pin", () => dispatch({ type:"pin", id }))}
        {command(group ? "splitLeft" : "splitRight", () => dispatch({ type:"split", id }))}
        {(dual || tabs.length > 1) && command(group ? "moveLeft" : "moveRight", () =>
          dispatch({ type:"move", id, destination:{ group:other(group) } }))}
        {dual && command("swap", () => dispatch({ type:"swap" }))}
        {dual && command("merge", () => dispatch({ type:"merge" }))}
        <hr />
        {tab.kind === "diff" && command("showFile", () => dispatch({ type:"open", path, destination:{ group } }))}
        {command("path", () => void fileAction(project, path, "path"))}
        {!!path && !isExternal(path) && !project.file && command("relative", () => void fileAction(project, path, "relative"))}
        {tab.kind !== "diff" && command("inWindow", () => void newWindow(project.id, path || undefined))}
        {project.vscode && hasSource(path) && command("vscode", () => void fileAction(project, path, "vscode"))}
        {command("reveal", () => void fileAction(project, path, "reveal"))}
        {tab.kind !== "folder" && canOpen(project, path) && command("external", () => void fileAction(project, path, "open"))}
      </ContextMenu.Popup>
    </ContextMenu.Positioner>
  </ContextMenu.Portal>;
}

export function TabStrip(props: Props) {
  const { group, tabs, current, project, dispatch } = props;
  const t = useMessages();
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = strip.current!;
    const reveal = () => el.querySelector(".active")?.scrollIntoView({ inline:"nearest", block:"nearest" });
    reveal();
    const resize = new ResizeObserver(reveal);
    resize.observe(el);
    return () => resize.disconnect();
  }, [current?.id, current?.pinned, tabs.length]);
  return <div ref={strip} className="tabstrip" data-tauri-drag-region role="tablist"
    aria-label={t(group ? "rightGroup" : "leftGroup")}
    onWheel={e => { if (!e.deltaX && !e.ctrlKey) e.currentTarget.scrollLeft += e.deltaY; }}>
    {project && tabs.map((tab, index) => {
      const { id, page:{ path } } = tab;
      const full = absolutePath(project, path);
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
          <ContextMenu.Trigger role="tab" aria-label={label} aria-description={full}
            aria-selected={tab === current} tabIndex={tab === current ? 0 : -1} data-tab-id={id}
            className={"tab" + (tab === current ? " active" : "") + (tab.pinned ? " pinned" : "")}
            onClick={focus} onDoubleClick={() => dispatch({ type:"keep", id })}
            onAuxClick={e => { if (e.button === 1) close(); }}
            onKeyDown={e => {
              if (e.target !== e.currentTarget) return;
              if (e.key === "Enter" || e.key === " ") focus();
              else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                const next = tabs[(index + (e.key === "ArrowLeft" ? -1 : 1) + tabs.length) % tabs.length];
                dispatch({ type:"focus", id:next.id });
                strip.current?.querySelector<HTMLElement>('[data-tab-id="' + next.id + '"]')?.focus();
              } else return;
              e.preventDefault();
            }}>
            {tab.pinned ? <Pin /> : tab.kind === "diff" ? <FileDiff /> : tab.kind === "folder" ? <FolderOpen /> : <Icon />}
            <span className="tab-label" style={{ fontStyle:tab.preview ? "italic" : undefined }}>{label}</span>
            <button className="tab-close" aria-label={t("close")} tabIndex={-1}
              onClick={e => { e.stopPropagation(); close(); }}><X /></button>
          </ContextMenu.Trigger>
        </Tooltip>
        <TabActions {...props} project={project} tab={tab} />
      </ContextMenu.Root>;
    })}
  </div>;
}
