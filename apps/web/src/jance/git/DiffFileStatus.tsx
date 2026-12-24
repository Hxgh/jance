import { ChevronDown, ChevronRight, ExternalLink, Minus, Plus, RotateCcw } from "lucide-react";
import { Tooltip } from "~/components/ui/tooltip";
import type { DiffFile } from "../core/bridge";
import { errorMessage, useMessages } from "../core/i18n";

export function DiffFileStatus({ file, collapsed, toggle, showScope, onDiff, onOpen, onToggleStage, onDiscard, blocked }: {
  file:DiffFile; collapsed:boolean; toggle?:() => void; showScope:boolean; blocked:boolean;
  onDiff:() => void; onOpen?:() => void; onToggleStage?:() => void; onDiscard?:() => void;
}) {
  const t = useMessages();
  const label = t(file.staged ? "unstage" : "stage");
  const message = file.status === "U" ? t("conflict") : file.error ? errorMessage(t, file.error)
    : file.patch ? "" : t(file.status === "?" ? "untracked" : "metadata");
  return <div className="multi-file-diff-status" data-status={file.error ?? file.status}>
    {toggle && <button type="button" aria-label={file.path} aria-expanded={!collapsed} onClick={toggle}>
      {collapsed ? <ChevronRight /> : <ChevronDown />}
    </button>}
    <span className="status" data-status={file.status} title={file.status === "?" ? t("untracked") : undefined}>{file.status}</span>
    <button type="button" className="filename" title={file.path} onClick={toggle ? onDiff : onOpen} disabled={!toggle && !onOpen}>{file.path}</button>
    {showScope && <span>{t(file.staged ? "staged" : "unstaged")}</span>}
    {message ? <span className="status-badge" title={message}>{message}</span> :
      <span className="stats"><span className="added">+{file.additions}</span> <span className="removed">−{file.deletions}</span></span>}
    {onDiscard && !file.staged && file.status !== "U" && <Tooltip label={t("discard")}>
      <button type="button" className="git-discard-action" disabled={blocked}
        aria-label={t("discard") + " · " + file.path} onClick={onDiscard}><RotateCcw /></button>
    </Tooltip>}
    {onToggleStage && file.status !== "U" && <Tooltip label={label}>
      <button type="button" disabled={blocked} aria-label={label + " · " + file.path}
        onClick={onToggleStage}>{file.staged ? <Minus /> : <Plus />}</button>
    </Tooltip>}
    {onOpen && <Tooltip label={t("showFile")}>
      <button type="button" aria-label={t("showFile") + " · " + file.path} onClick={onOpen}><ExternalLink /></button>
    </Tooltip>}
  </div>;
}

