import { useEffect, useState } from "react";
import { Braces, Check, Code, Copy, Ellipsis, Eye, WrapText } from "lucide-react";
import { FileBreadcrumbs } from "../explorer/FileBreadcrumbs";
import { OpenInPicker } from "../explorer/OpenInPicker";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { previewKind } from "../viewers/filePreviewMode";
import { absolutePath, canOpen, fileAction, type Project } from "../core/bridge";
import { useMessages } from "../core/i18n";
import { useShortcuts } from "../core/shortcuts";
import { isExternal } from "../core/tabs";

export type FileTools = { navigate:(path:string) => void };

export function FileToolbar({ project, path, navigate, text, pageOnly, source, wrap, command }: FileTools & {
  project:Project; path:string; text?:string; pageOnly?:boolean; source?:boolean; wrap?:boolean;
  command?:(name:string) => void;
}) {
  const t = useMessages();
  const shortcut = useShortcuts();
  const [copied, setCopied] = useState(false);
  const kind = previewKind(path);
  const copyLabel = t(copied ? "completed" : text === undefined ? "path" : pageOnly ? "copyPage" : "copy");
  const mode = t(source ? kind === "json" ? "json" : "preview" : "source");
  const ModeIcon = !source ? Code : kind === "json" ? Braces : Eye;
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1250);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text ?? absolutePath(project, path)); setCopied(true); }
    catch (detail) { window.dispatchEvent(new CustomEvent("file-error", { detail })); }
  };
  const run = command ?? (name => window.dispatchEvent(new CustomEvent("reader-command", { detail:name })));
  const readable = text !== undefined || kind === "pdf";
  return <div className="file-subheader">
    <FileBreadcrumbs project={project} path={path} navigate={navigate} />
    <div className="subheader-actions">
      <OpenInPicker project={project} path={path} />
      {source !== undefined && <button title={mode} aria-label={mode} onClick={() => run("toggleMode")}><ModeIcon /></button>}
      <button title={copyLabel} aria-label={copyLabel} onClick={copy}>{copied ? <Check /> : <Copy />}</button>
      {wrap !== undefined && <button title={t("wrap") + " · " + shortcut("wrap")} aria-label={t("wrap")}
        aria-pressed={wrap} onClick={() => run("wrap")}><WrapText /></button>}
      <Menu>
        <MenuTrigger title={t("view")} aria-label={t("view")}><Ellipsis /></MenuTrigger>
        <MenuPopup className="crumb-menu" align="end" finalFocus={false}>
          {readable && <>
            {(["find","goLine","larger","smaller","reset"] as const).map(name =>
              (name !== "goLine" || text !== undefined) && <MenuItem key={name} onClick={() => run(name)}>
                {t(name)}<kbd className="ml-auto">{shortcut(name)}</kbd>
              </MenuItem>)}
            <div className="git-menu-separator" />
          </>}
          <MenuItem onClick={() => void fileAction(project, path, "path")}>{t("path")}</MenuItem>
          {!project.file && !isExternal(path) && <MenuItem onClick={() => void fileAction(project, path, "relative")}>{t("relative")}</MenuItem>}
          <MenuItem onClick={() => void fileAction(project, path, "reveal")}>{t("reveal")}</MenuItem>
          <MenuItem disabled={!canOpen(project, path)} onClick={() => void fileAction(project, path, "open")}>{t("external")}</MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  </div>;
}
