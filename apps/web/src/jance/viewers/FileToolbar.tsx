import { useEffect, useState, type ReactNode } from "react";
import { Braces, Check, Code, Copy, Ellipsis, Eye, Pencil, Play, RotateCcw, Save } from "lucide-react";
import { Tooltip } from "~/components/ui/tooltip";
import { FileBreadcrumbs } from "../explorer/FileBreadcrumbs";
import { OpenInPicker } from "../explorer/OpenInPicker";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { previewKind } from "../core/fileKind";
import { absolutePath, fileAction, type FileVersion, type Project } from "../core/bridge";
import { useMessages } from "../core/i18n";
import { useShortcuts } from "../core/shortcuts";
import { isExternal } from "../core/tabs";

export type FileTools = { navigate:(path:string) => void };

function formatEncoding(encoding?: FileVersion["encoding"]) {
  switch (encoding) {
    case "utf-8": return "UTF-8";
    case "utf-8-bom": return "UTF-8 BOM";
    case "utf-16le": return "UTF-16 LE";
    case "utf-16be": return "UTF-16 BE";
    case "gb18030": return "GB18030";
    case "euc-kr": return "EUC-KR";
    default: return "";
  }
}

function formatEol(eol?: FileVersion["eol"]) {
  if (eol === "lf") return "LF";
  if (eol === "crlf") return "CRLF";
  if (eol === "mixed") return "CRLF/LF";
  return "";
}

export function FileToolbar({ project, path, navigate, text, pageOnly, source, wrap, command, editing, dirty, saving, encoding, eol, previewOptions }: FileTools & {
  editing?:boolean; dirty?:boolean; saving?:boolean;
  project:Project; path:string; text?:string; pageOnly?:boolean; source?:boolean; wrap?:boolean;
  encoding?:FileVersion["encoding"]; eol?:FileVersion["eol"];
  previewOptions?:ReactNode;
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
  const readable = text !== undefined || kind === "pdf" || kind === "docx" || kind === "xlsx" || kind === "pptx";
  const canFind = text !== undefined || kind === "pdf" || kind === "docx" || kind === "xlsx";
  const editLabel = t(editing ? "finishEdit" : "edit");
  return <div className="file-subheader">
    <FileBreadcrumbs project={project} path={path} navigate={navigate} />
    <div className="subheader-actions">
      {dirty && <>
        <Tooltip label={t("discard")}>
          <button aria-label={t("discard")} disabled={saving} onClick={() => run("discard")}><RotateCcw /></button>
        </Tooltip>
        <Tooltip label={t("save") + " · " + shortcut("save")}>
          <button aria-label={t("save")} disabled={saving} onClick={() => run("save")}><Save /></button>
        </Tooltip>
      </>}
      {kind === "pptx" && <Tooltip label={t("slideshow")}>
        <button type="button" aria-label={t("slideshow")} onClick={() => run("slideshow")}><Play /></button>
      </Tooltip>}
      {editing !== undefined && <Tooltip label={editLabel + " · " + shortcut("edit")}>
        <button aria-label={editLabel} aria-pressed={editing} onClick={() => run("edit")}><Pencil /></button>
      </Tooltip>}
      {source !== undefined && <Tooltip label={mode}>
        <button type="button" aria-label={mode} onClick={() => run("toggleMode")}><ModeIcon /></button>
      </Tooltip>}
      <Tooltip label={copyLabel}>
        <button type="button" aria-label={copyLabel} onClick={copy}>{copied ? <Check /> : <Copy />}</button>
      </Tooltip>
      <span className="subheader-divider" aria-hidden="true" />
      <OpenInPicker project={project} path={path} />
      <Menu>
        <Tooltip label={t("view")}>
          <MenuTrigger aria-label={t("view")}><Ellipsis /></MenuTrigger>
        </Tooltip>
        <MenuPopup className="crumb-menu" align="end" finalFocus={false}>
          {previewOptions && <>{previewOptions}<div className="git-menu-separator" /></>}
          {readable && <>
            {(["find","goLine","larger","smaller","reset"] as const).map(name =>
              (name !== "goLine" || text !== undefined) && (name !== "find" || canFind) && <MenuItem key={name} onClick={() => run(name)}>
                {t(name)}<kbd className="ml-auto">{shortcut(name)}</kbd>
              </MenuItem>)}
            {wrap !== undefined && <MenuItem closeOnClick={false} onClick={() => run("wrap")}>
              <span>{t("wrap")}</span>
              {wrap && <Check className="ml-auto" />}
              <kbd className={wrap ? undefined : "ml-auto"}>{shortcut("wrap")}</kbd>
            </MenuItem>}
            <div className="git-menu-separator" />
          </>}
          <MenuItem onClick={() => void fileAction(project, path, "path")}>{t("path")}</MenuItem>
          {!project.file && !isExternal(path) && <MenuItem onClick={() => void fileAction(project, path, "relative")}>{t("relative")}</MenuItem>}
          {encoding && <>
            <div className="git-menu-separator" />
            <MenuItem disabled>{[formatEncoding(encoding), formatEol(eol)].filter(Boolean).join(" · ")}</MenuItem>
          </>}
        </MenuPopup>
      </Menu>
    </div>
  </div>;
}
