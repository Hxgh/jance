import { ChevronDown, ChevronRight, ExternalLink, Minus, Plus } from "lucide-react";
import type { DiffFile } from "../core/bridge";
import { errorMessage, useMessages } from "../core/i18n";

export function DiffFileStatus({ file, collapsed, toggle, showScope, onDiff, onOpen, onToggleStage, blocked }: {
  file:DiffFile; collapsed:boolean; toggle?:() => void; showScope:boolean; blocked:boolean;
  onDiff:() => void; onOpen?:() => void; onToggleStage?:() => void;
}) {
  const t = useMessages();
  const label = t(file.staged ? "unstage" : "stage");
  const message = file.status === "?" ? t("untracked") : file.status === "U" ? t("conflict")
    : file.error ? errorMessage(t, file.error) : !file.patch ? t("metadata") : "";
  return <div className="multi-file-diff-status" data-status={file.error ?? file.status}>
    {toggle && <button aria-label={file.path} aria-expanded={!collapsed} onClick={toggle}>
      {collapsed ? <ChevronRight /> : <ChevronDown />}
    </button>}
    <span className="status" data-status={file.status}>{file.status}</span>
    <button className="filename" title={file.path} onClick={toggle ? onDiff : onOpen} disabled={!toggle && !onOpen}>{file.path}</button>
    {showScope && <span>{t(file.staged ? "staged" : "unstaged")}</span>}
    {message ? <span className="status-badge" title={message}>{message}</span> :
      <span className="stats"><span className="added">+{file.additions}</span> <span className="removed">−{file.deletions}</span></span>}
    {onToggleStage && file.status !== "U" && <button disabled={blocked} title={label} aria-label={label + " · " + file.path}
      onClick={onToggleStage}>{file.staged ? <Minus /> : <Plus />}</button>}
    {onOpen && <button title={t("showFile")} aria-label={t("showFile") + " · " + file.path} onClick={onOpen}><ExternalLink /></button>}
  </div>;
}

