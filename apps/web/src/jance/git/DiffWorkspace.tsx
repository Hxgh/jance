import { lazy, Suspense, useEffect, useState, type Dispatch } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, ChevronsDownUp, ChevronsUpDown, Columns2, FlaskConicalOff, FolderGit2,
  GitBranch, GitCommitHorizontal, GitCompare, Pilcrow, RefreshCw, Rows3, WrapText } from "lucide-react";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { DiffPanelShell } from "./DiffPanelShell";
import { PierreDiffFileTree } from "./DiffFileTree";
import { diffItemId, diffStats } from "./diffFileTree.logic";
import { useHideTestFiles } from "./useHideTestFiles";
import { checkoutInfo, gitBatchPatches, history, openWorktree, switchBranch, type Change, type CheckoutInfo,
  type DiffFile, type DiffScope, type History, type Project } from "../core/bridge";
import { CommitMenu, type GitActions } from "./CommitMenu";
import { basename, type Action, type Tab } from "../core/tabs";
import { errorMessage, useMessages } from "../core/i18n";
import { useShortcuts } from "../core/shortcuts";
import type { Collection } from "../shell/App";

const MultiFileDiffPanel = lazy(() => import("./MultiFileDiffPanel")
  .then(module => ({ default:module.MultiFileDiffPanel })));

const report = (detail:unknown) => window.dispatchEvent(new CustomEvent("file-error", { detail }));

function BranchMenu({ project, collection, branch }: { project:Project; collection:Collection; branch?:string }) {
  const t = useMessages();
  const [info, setInfo] = useState<CheckoutInfo>();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setInfo(undefined);
    void checkoutInfo(project.id).then(next => { if (live) setInfo(next); }, reason => {
      if (live) { setOpen(false); report(reason); }
    });
    return () => { live = false; };
  }, [open, project]);
  const others = info?.worktrees.filter(tree => !tree.current) ?? [];
  const occupied = new Set(others.map(tree => tree.branch));
  function worktree(path:string) {
    const existing = collection.items.find(item => item.root === path);
    if (existing) collection.select(existing);
    else void openWorktree(project.id, path).catch(report);
  }
  return <Menu open={open} onOpenChange={setOpen}>
    <MenuTrigger className="branch-pill" aria-label={t("switchBranch")} title={t("switchBranch") + " · " + (branch || "HEAD")}>
      <GitBranch /><span>{branch || "HEAD"}</span><ChevronDown />
    </MenuTrigger>
    <MenuPopup className="crumb-menu git-menu" align="start">
      {!info ? <MenuItem disabled>{t("loading")}</MenuItem> : <>
        <div className="git-menu-title">{t("switchBranch")}</div>
        <MenuItem disabled><GitBranch /><span>{info.branch || t("detached")}</span><Check className="ml-auto" /></MenuItem>
        {!info.atRoot && <MenuItem disabled>{t("rootOnly")}</MenuItem>}
        {info.branches.filter(name => !occupied.has(name)).map(name =>
          <MenuItem key={name} disabled={!info.atRoot} title={name}
            onClick={() => void switchBranch(project.id, info, name).catch(report).finally(project.updates.refresh)}>
            <GitBranch /><span>{name}</span>
          </MenuItem>)}
        {!!others.length && <div className="git-menu-title">{t("worktrees")}</div>}
        {others.map(tree => <MenuItem key={tree.path} title={tree.path} onClick={() => worktree(tree.path)}>
          <FolderGit2 /><span>{tree.branch || t("detached")}</span><span className="git-detail">{basename(tree.path)}</span>
        </MenuItem>)}
      </>}
    </MenuPopup>
  </Menu>;
}

function ScopeMenu({ project, scope, select }: { project:Project; scope:DiffScope; select:(value:DiffScope) => void }) {
  const t = useMessages();
  const [open, setOpen] = useState(false);
  const [log, setLog] = useState<History>();
  const [error, setError] = useState<unknown>();
  const [section, setSection] = useState<"branch" | "commit">();
  useEffect(() => {
    if (!open) return;
    let live = true;
    setLog(undefined);
    setError(undefined);
    setSection(typeof scope === "string" ? undefined : scope.kind);
    void history(project.id).then(value => { if (live) setLog(value); }, reason => { if (live) setError(reason); });
    return () => { live = false; };
  }, [project, open, scope]);
  const label = typeof scope === "string" ? t(scope) : scope.kind === "commit" ? scope.reference.slice(0,7) : scope.reference;
  return <Menu open={open} onOpenChange={setOpen}>
    <MenuTrigger className="branch-pill scope-pill" aria-label={t("scope")} title={label}>
      <span>{label}</span><ChevronDown />
    </MenuTrigger>
    <MenuPopup className="crumb-menu git-menu" align="start">
      {(["unstaged","staged","all"] as const).map(value => <MenuItem key={value} onClick={() => select(value)}>
        {t(value)}{scope === value && <Check className="ml-auto" />}
      </MenuItem>)}
      <div className="git-menu-separator" />
      <MenuItem closeOnClick={false} onClick={() => setSection("branch")}><GitCompare />{t("branchMenu")}</MenuItem>
      <MenuItem closeOnClick={false} onClick={() => setSection("commit")}><GitCommitHorizontal />{t("timelineMenu")}</MenuItem>
      {section && (!log ? <MenuItem disabled>{error ? errorMessage(t, error) : t("loading")}</MenuItem>
        : section === "branch" ? log.branches.length ? log.branches.map(name =>
          <MenuItem key={name} title={name} onClick={() => select({ kind:"branch", reference:name })}>
            <GitBranch /><span>{name}</span>
          </MenuItem>) : <MenuItem disabled>{t("none")}</MenuItem>
        : log.commits.length ? log.commits.map(commit =>
          <MenuItem key={commit.id} title={[commit.subject,commit.author,new Date(commit.time * 1000).toLocaleString(),commit.id].join(" · ")}
            onClick={() => select({ kind:"commit", reference:commit.id })}>
            <span>{commit.subject}</span><code className="git-detail">{commit.id.slice(0,7)}</code>
          </MenuItem>) : <MenuItem disabled>{t("noCommits")}</MenuItem>)}
    </MenuPopup>
  </Menu>;
}

const scopes = new WeakMap<Tab["page"], DiffScope>();
const empty:DiffFile[] = [];

function usePreference(key:string, initial:string) {
  const [value, setValue] = useState(() => localStorage.getItem(key) ?? initial);
  return [value, (next:string) => { localStorage.setItem(key, next); setValue(next); }] as const;
}

export function DiffWorkspace({ project, collection, current, tab, changes, gitError, actions, tree, dispatch, onExitReview }: {
  project:Project; collection:Collection; current:boolean; tab:Tab; changes:Change[]; gitError:unknown; actions:GitActions;
  tree:HTMLElement | null; dispatch:Dispatch<Action>; onExitReview?: () => void;
}) {
  const t = useMessages();
  const shortcut = useShortcuts();
  const [scope, setScope] = useState<DiffScope>(() => scopes.get(tab.page) ?? "all");
  const [result, setResult] = useState<{ files:DiffFile[]; version:number; error?:unknown }>();
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [reveal, setReveal] = useState<{ id:string }>();
  const [style, setStyle] = usePreference("jance.diff.style", "unified");
  const [wrap, setWrap] = usePreference("jance.diff.wrap", "0");
  const [space, setSpace] = usePreference("jance.diff.space", "0");
  const { visibleFiles:files, hideTestFiles, setHideTestFiles } = useHideTestFiles(result?.files ?? empty);
  const stats = diffStats(files);
  const comparison = typeof scope !== "string";
  useEffect(() => {
    let live = true;
    void gitBatchPatches(project.id, scope).then(next => {
      if (live) setResult(old => ({ files:next, version:(old?.version ?? 0) + 1 }));
    }, error => { if (live) setResult({ files:empty, version:0, error }); });
    return () => { live = false; };
  }, [project, scope, changes]);
  const choose = (next:DiffScope) => {
    if (next === scope) return;
    scopes.set(tab.page, next);
    setScope(next);
    setResult(undefined);
    setReveal(undefined);
    setCollapsed(new Set());
  };
  const toggle = (id:string) => setCollapsed(old => {
    const next = new Set(old);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const select = (path:string) => {
    const file = files.find(item => item.path === path);
    if (!file) return;
    const id = diffItemId(file);
    if (collapsed.has(id)) toggle(id);
    setReveal({ id });
  };
  const openFile = (path:string) => dispatch({ type:"open", path, destination:{ group:tab.group } });
  const openDiff = (file:Change) => dispatch({ type:"open", path:file.path, staged:file.staged,
    scope:comparison ? scope : undefined, destination:{ group:tab.group } });
  const patches = files.filter(file => file.patch).map(diffItemId);
  const folded = patches.length > 0 && patches.every(id => collapsed.has(id));
  const expandLabel = t(folded ? "expandAll" : "collapseAll");
  const error = gitError || result?.error;
  const toolbar = <>
    <BranchMenu project={project} collection={collection} branch={actions.info?.branch} />
    <ScopeMenu project={project} scope={scope} select={choose} />
    <div className="subheader-actions">
      <span className="diff-stats"><span className="added">+{stats.additions}</span> <span className="removed">−{stats.deletions}</span></span>
      <button title={t("refresh") + " · " + shortcut("refresh")} aria-label={t("refresh")} onClick={project.updates.refresh}><RefreshCw /></button>
      <button title={expandLabel} aria-label={expandLabel} disabled={!patches.length} onClick={() => setCollapsed(new Set(folded ? [] : patches))}>
        {folded ? <ChevronsUpDown /> : <ChevronsDownUp />}
      </button>
      <div className="diff-style">
        <button aria-pressed={style !== "split"} title={t("unified")} aria-label={t("unified")} onClick={() => setStyle("unified")}><Rows3 /></button>
        <button aria-pressed={style === "split"} title={t("sideBySide")} aria-label={t("sideBySide")} onClick={() => setStyle("split")}><Columns2 /></button>
      </div>
      <button title={t("wrap")} aria-label={t("wrap")} aria-pressed={wrap === "1"} onClick={() => setWrap(wrap === "1" ? "0" : "1")}><WrapText /></button>
      <button title={t("whitespace")} aria-label={t("whitespace")} aria-pressed={space === "1"} onClick={() => setSpace(space === "1" ? "0" : "1")}><Pilcrow /></button>
      <button title={t("hideTests")} aria-label={t("hideTests")} aria-pressed={hideTestFiles} onClick={() => setHideTestFiles(!hideTestFiles)}><FlaskConicalOff /></button>
      <CommitMenu actions={actions} comparison={comparison} />
    </div>
  </>;
  return <DiffPanelShell toolbar={toolbar}>
    {current && tree && createPortal(<PierreDiffFileTree changes={files} onSelect={select} onDiff={openDiff}
      onOpen={comparison ? undefined : openFile} />, tree)}
    {error ? <div className="message">{errorMessage(t,error)}</div> : !result ? <div className="message">{t("loading")}</div> :
      <Suspense fallback={<div className="message">{t("loading")}</div>}>
      <MultiFileDiffPanel files={files} current={current} version={result.version} diffStyle={style === "split" ? "split" : "unified"}
        showScope={scope === "all"} wrap={wrap === "1"} whitespace={space === "1"} blocked={actions.blocked}
        collapsed={collapsed} toggle={toggle} reveal={reveal} onDiff={openDiff} onOpenFile={comparison ? undefined : openFile}
        onStage={comparison ? undefined : file => void actions.perform(file.staged ? "unstage" : "stage", [file])}
        onExitReview={onExitReview} />
      </Suspense>}
  </DiffPanelShell>;
}
