import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, ChevronDown, Download, GitCommitHorizontal, Minus, Plus, RotateCcw } from "lucide-react";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Tooltip } from "~/components/ui/tooltip";
import { absolutePath, gitAction, gitActionInfo, type ActionInfo, type Change, type GitAction, type Project } from "../core/bridge";
import { discardDraft, getDraft } from "../core/drafts";
import { errorMessage, useMessages } from "../core/i18n";
import { matchShortcut, useShortcuts } from "../core/shortcuts";
import { groupChanges, hidesCommitTargets, resolveGitQuickAction, type GitCommitPreference } from "./gitActions.logic";

const drafts = new WeakMap<Project, string>();
const prefKey = "jance.git.commitPreference";
const modeKey = "jance.git.drawerMode";

export function useGitActions(project:Project | undefined, changes:Change[], error:unknown, enabled:boolean) {
  const [info, setInfo] = useState<ActionInfo>();
  const [failure, setFailure] = useState<unknown>();
  const [actionError, setActionError] = useState<unknown>();
  const [pending, setPending] = useState<GitAction>();
  const [message, setMessage] = useState(() => project && drafts.get(project) || "");
  const [preference, setPreferenceState] = useState<GitCommitPreference>(() =>
    localStorage.getItem(prefKey) === "commit" ? "commit" : "commitPush");
  const [drawerMode, setDrawerModeState] = useState<"list" | "tree">(() =>
    localStorage.getItem(modeKey) === "tree" ? "tree" : "list");
  const [focusTicket, setFocusTicket] = useState(0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const prevProject = useRef(project);

  useEffect(() => {
    if (prevProject.current !== project) {
      prevProject.current = project;
      setInfo(undefined);
      setFailure(undefined);
      setActionError(undefined);
      setMessage(project && drafts.get(project) || "");
    }
    if (!project || !enabled) return;
    let live = true;
    void gitActionInfo(project.id).then(next => {
      if (live) { setInfo(next); setFailure(undefined); }
    }, reason => { if (live) setFailure(reason); });
    return () => { live = false; };
  }, [project, changes, enabled]);

  const { staged, unstaged, conflicts } = useMemo(() => groupChanges(changes), [changes]);
  const loadError = error || failure;
  const indexBlocked = !!loadError || conflicts.length > 0 || !!pending || !!info?.operation || !info;
  const quick = useMemo(() => resolveGitQuickAction({
    info, stagedCount:staged.length, unstagedCount:unstaged.length, conflictCount:conflicts.length,
    preference, message, busy:!!pending, hasError:!!loadError,
  }), [info, staged.length, unstaged.length, conflicts.length, preference, message, pending, loadError]);

  const draft = (text:string) => {
    if (project) drafts.set(project, text);
    setMessage(text);
  };
  const setPreference = (next:GitCommitPreference) => {
    localStorage.setItem(prefKey, next);
    setPreferenceState(next);
  };
  const setDrawerMode = (next:"list" | "tree") => {
    localStorage.setItem(modeKey, next);
    setDrawerModeState(next);
  };
  const requestFocusCommit = useCallback(() => setFocusTicket(value => value + 1), []);
  const clearFocusCommit = useCallback(() => setFocusTicket(0), []);

  async function perform(op:GitAction, files:Change[] = []) {
    if (!project || !info) return;
    const isIndex = op === "stage" || op === "unstage";
    const isDiscard = op === "discard";
    const isCommit = op === "commit" || op === "commit_and_push";
    if ((isIndex || isDiscard) && (indexBlocked || !files.length)) return;
    if (isDiscard && !info.atRoot) return;
    if (isCommit && (!(op === "commit" ? quick.canCommit : quick.canCommitAndPush) || !message.trim())) return;
    if (op === "fetch" && !quick.canFetch) return;
    if (op === "pull" && !quick.canPull) return;
    if (op === "push" && !quick.canPush) return;
    setPending(op);
    setActionError(undefined);
    const paths = isIndex || isDiscard ? files.map(file => file.path)
      : isCommit && staged.length === 0 ? unstaged.map(file => file.path) : [];
    const body = isCommit ? message : "";
    try {
      const done = await gitAction(project.id, info.token, op, paths, body);
      if (done && isDiscard) {
        for (const file of files) {
          const key = absolutePath(project, file.path);
          if (!getDraft(key)?.saving) discardDraft(key);
        }
      }
      if (done && isCommit && drafts.get(project) === message) {
        drafts.delete(project);
        setMessage("");
      }
    } catch (reason) {
      if (reason === "commitSavedPushFailed" && drafts.get(project) === message) {
        drafts.delete(project);
        setMessage("");
      }
      const code = reason === "gitError" ? "gitErrorAction" : reason;
      setActionError(code);
      window.dispatchEvent(new CustomEvent("file-error", { detail:code }));
    } finally {
      setPending(undefined);
      project.updates.refresh();
    }
  }
  const performPrimary = () => { if (quick.op && quick.enabled) void perform(quick.op); };
  const chooseCommitMode = (next:GitCommitPreference) => {
    setPreference(next);
    const op:GitAction = next === "commitPush" ? "commit_and_push" : "commit";
    if (message.trim() && (op === "commit" ? quick.canCommit : quick.canCommitAndPush)) void perform(op);
  };
  return {
    info, pending, loadError, actionError, indexBlocked, quick,
    staged, unstaged, conflicts, message, draft,
    preference, chooseCommitMode, drawerMode, setDrawerMode,
    inputRef, focusTicket, requestFocusCommit, clearFocusCommit,
    perform, performPrimary,
  };
}

export type GitActions = ReturnType<typeof useGitActions>;

function dockCopy(actions:GitActions, t:ReturnType<typeof useMessages>, shortcut:(id:"commit") => string) {
  const { info, quick, actionError, staged, unstaged } = actions;
  const hasChanges = staged.length > 0 || unstaged.length > 0;
  const branch = info?.branch || "HEAD";
  const upstream = info?.upstream || "";
  const primaryLabel = quick.op === "commit_and_push"
    ? `${t(quick.willStageAll ? "stageCommitPush" : "commitAndPush")} (${quick.targetCount})`
    : quick.op === "commit"
      ? `${t(quick.willStageAll ? "stageAndCommit" : "commit")} (${quick.targetCount})`
      : quick.op === "push" ? `${t("push")} ↑${info?.ahead ?? 0}`
      : quick.op === "pull" ? `${t("pullShort")} ↓${info?.behind ?? 0}`
      : quick.op === "fetch" ? t("fetch")
      : quick.reason === "gitDiverged" ? `${t("gitDiverged")} ↑${info?.ahead ?? 0} ↓${info?.behind ?? 0}`
      : t(quick.reason ?? "loading");
  const primaryTip = quick.kind === "commit" ? `${primaryLabel} · ${shortcut("commit")}` : primaryLabel;
  const statusTone = actionError ? "error"
    : quick.reason === "gitConflict" || quick.reason === "gitDiverged" || (hasChanges && (info?.behind ?? 0) > 0) ? "warn"
    : "muted";
  const statusText = actionError ? errorMessage(t, actionError)
    : quick.reason === "gitErrorAction" && actions.loadError ? errorMessage(t, actions.loadError)
    : quick.reason === "gitDiverged" ? `${branch} → ${upstream} · ↑${info?.ahead ?? 0} ↓${info?.behind ?? 0}`
    : quick.reason && (quick.op !== null || quick.reason !== "noUpstream") ? t(quick.reason)
    : hasChanges && upstream && (info?.behind ?? 0) > 0 ? `${branch} → ${upstream} · ${t("behind")} ↓${info?.behind}`
    : hasChanges && info && !upstream ? `${branch} · ${t("noUpstream")}`
    : upstream ? `${branch} → ${upstream}${info?.ahead ? ` · ↑${info.ahead}` : ""}${info?.behind ? ` · ↓${info.behind}` : ""}`
    : quick.reason === "noUpstream" ? t("noUpstream") : "";
  return { hasChanges, upstream, primaryLabel, primaryTip, statusTone, statusText };
}

export function GitCommitDock({ actions, visible, onShowAll }: {
  actions:GitActions; visible:ReturnType<typeof groupChanges>; onShowAll:() => void;
}) {
  const t = useMessages();
  const shortcut = useShortcuts();
  const { info, pending, indexBlocked, quick, message, draft,
    preference, chooseCommitMode, inputRef, focusTicket, clearFocusCommit, perform } = actions;
  const { staged, unstaged } = visible;
  const reveal = quick.kind === "commit" && hidesCommitTargets(actions, visible);
  const performPrimary = reveal ? onShowAll : actions.performPrimary;
  useEffect(() => {
    if (!focusTicket || !quick.showTextarea) return;
    inputRef.current?.focus();
    clearFocusCommit();
  }, [focusTicket, quick.showTextarea, inputRef, clearFocusCommit]);
  const { hasChanges, upstream, primaryLabel, primaryTip, statusTone, statusText } = dockCopy(actions, t, shortcut);
  const label = reveal ? t("all") : primaryLabel;
  const PrimaryIcon = quick.op === "push" ? ArrowUp : quick.op === "pull" ? ArrowDown : quick.op === "fetch" ? Download : null;
  return <div className="git-commit-dock">
    {quick.showTextarea && <textarea ref={inputRef} className="git-commit-input"
      aria-label={t("commitMessage")} placeholder={t("commitMessage") + " · " + shortcut("commit")} rows={2}
      value={message} disabled={indexBlocked || !!pending}
      onChange={event => draft(event.target.value)}
      onKeyDown={event => {
        if (matchShortcut(event.nativeEvent, "commit") === "commit") {
          event.preventDefault();
          performPrimary();
        }
      }} />}
    <div className={"git-primary-split" + (quick.tone === "secondary" ? " is-secondary" : "")}>
      <Tooltip label={reveal ? label : primaryTip}>
        <button type="button" className="git-primary-main" aria-label={label}
          disabled={(!reveal && !quick.enabled) || !!pending} onClick={performPrimary}>
          {PrimaryIcon && <PrimaryIcon />}<span>{label}</span>
        </button>
      </Tooltip>
      <Menu>
        <Tooltip label={t("gitOptions")}>
          <MenuTrigger className="git-primary-more" aria-label={t("gitOptions")} disabled={!!pending || !info}>
            <ChevronDown />
          </MenuTrigger>
        </Tooltip>
        <MenuPopup className="crumb-menu git-menu" align="end" side="top">
          {hasChanges && <>
            <MenuItem disabled={reveal || !quick.canCommitAndPush} onClick={() => chooseCommitMode("commitPush")}>
              <ArrowUp /><span>{t(quick.willStageAll ? "stageCommitPush" : "commitAndPush")}</span>
              {preference === "commitPush" && <Check className="ml-auto" />}
            </MenuItem>
            <MenuItem disabled={reveal || !quick.canCommit} onClick={() => chooseCommitMode("commit")}>
              <GitCommitHorizontal /><span>{t(quick.willStageAll ? "stageAndCommit" : "commitOnly")}</span>
              {preference === "commit" && <Check className="ml-auto" />}
            </MenuItem>
            <div className="git-menu-separator" />
            <MenuItem disabled={indexBlocked || !unstaged.length} onClick={() => void perform("stage", unstaged)}>
              <Plus /><span>{t("stageAll")}</span>
            </MenuItem>
            <MenuItem disabled={indexBlocked || !staged.length} onClick={() => void perform("unstage", staged)}>
              <Minus /><span>{t("unstageAll")}</span>
            </MenuItem>
            <MenuItem className="git-menu-danger" disabled={indexBlocked || !info?.atRoot || !unstaged.length}
              onClick={() => void perform("discard", unstaged)}>
              <RotateCcw /><span>{t("discardAll")}</span>
            </MenuItem>
            <div className="git-menu-separator" />
          </>}
          <div className="git-menu-title">{upstream || t("noUpstream")}</div>
          <MenuItem disabled={!quick.canFetch} onClick={() => void perform("fetch")}>
            <Download /><span>{t("fetch")}</span>
          </MenuItem>
          <MenuItem disabled={!quick.canPull} onClick={() => void perform("pull")}>
            <ArrowDown /><span>{t("pull")} ({info?.behind ?? 0})</span>
          </MenuItem>
          <MenuItem disabled={!quick.canPush} onClick={() => void perform("push")}>
            <ArrowUp /><span>{t("push")} ({info?.ahead ?? 0})</span>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
    {statusText && <div className="git-dock-status" data-tone={statusTone} role="status">{statusText}</div>}
  </div>;
}
