import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, CloudUpload, Download, Minus, Plus } from "lucide-react";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { gitAction, gitActionInfo, type ActionInfo, type Change, type GitAction, type Project } from "../core/bridge";
import { errorMessage, useMessages } from "../core/i18n";
import { matchShortcut, useShortcuts } from "../core/shortcuts";

const drafts = new WeakMap<Project, string>();

export function useGitActions(project:Project | undefined, changes:Change[], error:unknown, enabled:boolean) {
  const t = useMessages();
  const [info, setInfo] = useState<ActionInfo>();
  const [failure, setFailure] = useState<unknown>();
  const [pending, setPending] = useState<GitAction>();
  const [message, setMessage] = useState(() => project && drafts.get(project) || "");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!project || !enabled) return;
    let live = true;
    setInfo(undefined);
    void gitActionInfo(project.id).then(next => {
      if (live) { setInfo(next); setFailure(undefined); }
    }, reason => { if (live) setFailure(reason); });
    return () => { live = false; };
  }, [project, changes, enabled]);

  const staged = changes.filter(file => file.staged);
  const unstaged = changes.filter(file => !file.staged && file.status !== "U");
  const warning = error || failure ? errorMessage(t, error || failure)
    : changes.some(file => file.status === "U") ? t("gitConflict")
    : pending || info?.operation ? t("gitBusy") : !info ? t("loading") : "";
  const blocked = !!warning;
  const commitWarning = warning || (!info?.atRoot ? t("gitRoot") : !staged.length ? t("noStaged") : "");
  const canCommit = !commitWarning && !!message.trim();
  const draft = (text:string) => {
    if (project) drafts.set(project, text);
    setMessage(text);
  };
  async function perform(op:GitAction, files:Change[] = []) {
    if (!project || !info || blocked || (op === "commit" && !canCommit)) return;
    setPending(op);
    try {
      const done = await gitAction(project.id, info.token, op, files.map(file => file.path), op === "commit" ? message : "");
      if (done && op === "commit") {
        if (drafts.get(project) === message) { drafts.delete(project); setMessage(""); }
        setOpen(false);
      }
    } catch (reason) {
      setFailure(reason === "gitError" ? "gitErrorAction" : reason);
      window.dispatchEvent(new CustomEvent("file-error", { detail:reason === "gitError" ? "gitErrorAction" : reason }));
    } finally {
      setPending(undefined);
      project.updates.refresh();
    }
  }
  return { info, pending, blocked, open, setOpen, staged, unstaged, commitWarning, canCommit, message, draft, perform };
}

export type GitActions = ReturnType<typeof useGitActions>;

export function CommitMenu({ actions, comparison }: { actions:GitActions; comparison:boolean }) {
  const t = useMessages();
  const { info, staged, unstaged, perform, blocked } = actions;
  const remote = blocked || !info?.upstream || !info.atRoot || comparison;
  return <div className="open-in commit-actions">
    <button className="open-primary" title={t("commitStaged")} aria-label={t("commit")} disabled={comparison}
      onClick={() => actions.setOpen(true)}><CloudUpload /></button>
    <Menu>
      <MenuTrigger className="open-options" title={t("gitOptions")} aria-label={t("gitOptions")} disabled={comparison}><ChevronDown /></MenuTrigger>
      <MenuPopup className="crumb-menu git-menu" align="end">
        <MenuItem onClick={() => actions.setOpen(true)}><CloudUpload />{t("commit")} ({staged.length})</MenuItem>
        <MenuItem disabled={blocked || !unstaged.length} onClick={() => void perform("stage", unstaged)}><Plus />{t("stageAll")}</MenuItem>
        <MenuItem disabled={blocked || !staged.length} onClick={() => void perform("unstage", staged)}><Minus />{t("unstageAll")}</MenuItem>
        <div className="git-menu-separator" />
        <div className="git-menu-title">{info?.upstream || t("noUpstream")}</div>
        <MenuItem disabled={remote} onClick={() => void perform("fetch")}><Download />{t("fetch")}</MenuItem>
        <MenuItem disabled={remote || !!staged.length || !!unstaged.length} onClick={() => void perform("pull")}>
          <ArrowDown />{t("pull")} ({info?.behind ?? 0})</MenuItem>
        <MenuItem disabled={remote || !info?.ahead || !!info.behind} onClick={() => void perform("push")}>
          <ArrowUp />{t("push")} ({info?.ahead ?? 0})</MenuItem>
      </MenuPopup>
    </Menu>
  </div>;
}

export function CommitDialog({ actions }: { actions:GitActions }) {
  const { setOpen, canCommit, staged, draft, message, pending, commitWarning, perform } = actions;
  const t = useMessages();
  const shortcut = useShortcuts();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    input.current?.focus();
    return () => { if (el.open) el.close(); };
  }, []);
  return <dialog ref={dialog} className="kit-dialog kit-modal commit-dialog"
    onCancel={event => { event.preventDefault(); if (!pending) setOpen(false); }}
    onPointerDown={event => { if (event.target === event.currentTarget && !pending) setOpen(false); }}>
    <header>
      <div className="kit-modal-head">
        <div className="kit-modal-title-row">
          <strong>{t("commitStaged")}</strong>
          <span className="kit-badge">{staged.length}</span>
        </div>
      </div>
      <button type="button" className="kit-btn" disabled={!!pending} onClick={() => setOpen(false)}>{t("dismiss")}</button>
    </header>
    <div className="kit-modal-body">
      <textarea ref={input} aria-label={t("commitMessage")} placeholder={t("commitMessage")} rows={5}
        value={message} disabled={!!pending} onChange={event => draft(event.target.value)}
        onKeyDown={event => {
          if (matchShortcut(event.nativeEvent, "commit") === "commit") {
            event.preventDefault();
            void perform("commit");
          }
        }} />
      {commitWarning && <div className="kit-notice" role="status">{commitWarning}</div>}
    </div>
    <footer>
      <div className="kit-modal-actions">
        <button type="button" className="kit-btn primary" disabled={!canCommit} onClick={() => void perform("commit")}>
          {t("commit")} <kbd>{shortcut("commit")}</kbd>
        </button>
      </div>
    </footer>
  </dialog>;
}
