import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AppWindow, ArrowDownToLine, Check, ChevronDown, Columns2, File, FilePlus2, Folder, FolderOpen, History, PanelLeft, PanelRight, PanelRightClose, Plus, Search, Settings2, TextCursorInput, TextSearch, X } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Tooltip } from "~/components/ui/tooltip";
import { FileExplorerPane } from "../explorer/FileExplorerPane";
import { useWindowTheme } from "~/hooks/useTheme";
import { absolutePath, activateProject, cancelUpdate, checkUpdate, chooseProject, closeProject, downloadUpdate, getUpdateState, gitChanges, historyActivate, historyList, installUpdate, newWindow, openPath, openReleasePage, pauseUpdate, setUnsavedState, syncSnapButton, trashEntry, updateDock, windowEdited, type Change, type HistoryEntry, type Project, type UpdateState } from "../core/bridge";
import { activeTab, isExternal, other, reduce, stripTabs, type Action, type Destination, type Group, type Tab } from "../core/tabs";
import { dropDestination, useDrops } from "../core/drop";
import { remember, restore, type Snapshot } from "../core/session";
import { reduceWorkspace, windowDocuments, withWindowDocuments, type Collection } from "../core/workspace";
import { useDrawerSide, type DrawerSide } from "../core/layout";
import { createAutoInstallTracker, describeUpdateTrigger, setupWindowChrome, shouldAutoCloseUpdateModal, startUpdateLifecycle } from "../kit/panel";
import { TabStrip } from "./TabStrip";
import { UnsavedDialog, type CloseRequest, type GuardClose } from "./UnsavedDialog";
import { dirtyKeysUnderPath, discardDraftsUnderPath, getDirtyKeys, hasOtherOpenTab, planProjectClose, renameDraftPaths, useDirtyKeys } from "../core/drafts";
import { useGitActions } from "../git/GitCommitDock";
import { matchShortcut, useShortcuts } from "../core/shortcuts";
import { errorMessage, Language, messages, useMessages } from "../core/i18n";
import { version as appVersion } from "../../../../../package.json";

const FilePreviewPanel = lazy(() => import("../viewers/FilePreviewPanel"));
const FileBrowserPanel = lazy(() => import("../explorer/FileBrowserPanel").then(m => ({ default: m.FileBrowserPanel })));
const DiffWorkspace = lazy(() => import("../git/DiffWorkspace").then(m => ({ default: m.DiffWorkspace })));
const SettingsDialog = lazy(() => import("./SettingsDialog").then(m => ({ default: m.SettingsDialog })));
const UpdateDialog = lazy(() => import("./UpdateDialog").then(m => ({ default: m.UpdateDialog })));
const Finder = lazy(() => import("./Finder").then(m => ({ default: m.Finder })));
const Switcher = lazy(() => import("./Switcher").then(m => ({ default: m.Switcher })));
const OpenPathDialog = lazy(() => import("./OpenPathDialog").then(m => ({ default: m.OpenPathDialog })));
function BrandMark() {
  return <svg className="brand" viewBox="0 0 64 64" fill="currentColor" aria-hidden="true">
    <polygon points="8,14.5 21,9.5 21,49.5 8,54.5" fillOpacity="1" />
    <polygon points="25.5,9.5 38.5,14.5 38.5,54.5 25.5,49.5" fillOpacity="0.65" />
    <polygon points="43,14.5 56,9.5 56,49.5 43,54.5" fillOpacity="0.34" />
  </svg>;
}

const mac = /Mac/.test(navigator.platform);

type OpenMode = "startup" | "incoming" | "separate" | "current";
type Opened = { project: Project; paths: string[]; destination?: Destination; focusPath?:string; line?: number };
const views = new WeakMap<Project, Snapshot>();

export function App() {
  const documents = useRef<Tab[]>([]);
  const [locale, setLocale] = useState(localStorage.getItem("language") ?? "system");
  const [system, setSystem] = useState(navigator.language);
  const t = useMemo(() => messages(locale), [locale, system]);
  const [opened, setOpened] = useState<Opened>();
  const projects = useRef<Project[]>([]);
  const selected = useRef<Project | undefined>(undefined);
  const [error, setError] = useState<unknown>();
  const queue = useRef(Promise.resolve());
  const [request, setRequest] = useState<CloseRequest>();
  const edited = useDirtyKeys().size > 0;
  useLayoutEffect(() => {
    if (mac) void windowEdited(edited).catch(setError);
  }, [edited]);
  const guard = useCallback<GuardClose>(next => {
    if (!next.keys.length) next.proceed();
    else setRequest(current => current ?? next);
  }, []);
  const select = useCallback((project: Project, path?: string | null) => {
    selected.current = project;
    setOpened({ project, paths:[], focusPath:path ?? undefined });
    void activateProject(project.id).catch(setError);
  }, []);
  const close = useCallback((project: Project) => {
    const remaining = () => projects.current.filter(item => item !== project);
    if (!projects.current.includes(project) || projects.current.length === 1) return;
    const plan = planProjectClose(remaining(), item => views.get(item)?.session.tabs ?? [], documents.current);
    guard({
      scope:"project", keys:plan.keys, proceed:() => {
        const rest = remaining();
        plan.transfer();
        projects.current = rest;
        void closeProject(project.id).catch(setError);
        if (selected.current === project) select(rest.find(item => !item.file) ?? rest[0]);
        else setOpened({ project:selected.current!, paths:[] });
      },
    });
  }, [select, guard]);
  const commitOpened = useCallback(async (previous: Project | undefined, next: NonNullable<Awaited<ReturnType<typeof chooseProject>>>) => {
    const { project, paths } = next;
    if (project !== previous) {
      const items = projects.current;
      const duplicate = items.find(item => item.root === project.root);
      if (duplicate) {
        await closeProject(project.id);
        select(duplicate);
        return;
      }
      projects.current = [...items, project];
    }
    const destination = project === previous ? dropDestination(next.position) : undefined;
    selected.current = project;
    setOpened({ project, paths, destination, line: next.line ?? undefined });
    setError(next.skipped ? "skipped" : undefined);
  }, [select]);
  const open = useCallback(function enqueue(file = false, mode?: OpenMode) {
    queue.current = queue.current.then(async () => {
      const previous = selected.current;
      const source = mode === "separate" ? undefined : mode;
      const next = await chooseProject(previous, file, source, mode === "separate");
      if (!next) return;
      if (next.more) enqueue(false, "incoming");
      await commitOpened(previous, next);
    }).catch(setError);
  }, [commitOpened]);
  const submitPath = useCallback((raw: string) => new Promise<void>((resolve, reject) => {
    queue.current = queue.current.then(async () => {
      try {
        const previous = selected.current;
        const next = await openPath(previous, raw);
        if (next) await commitOpened(previous, next);
        resolve();
      } catch (reason) {
        reject(reason);
      }
    });
  }), [commitOpened]);

  useEffect(() => {
    const win = getCurrentWindow();
    let ready = false;
    const unlisten = win.listen("open-source", () => { if (ready) open(false, "incoming"); });
    void unlisten.then(() => { ready = true; open(false, "startup"); });
    const listeners = [
      unlisten,
      win.onCloseRequested(event => {
        const keys = getDirtyKeys();
        if (!keys.length) return;
        event.preventDefault();
        // A fresh close request runs desktop::save_window and now finds no pending edits.
        guard({ scope:"window", keys, proceed:() => void win.close().catch(setError) });
      }),
      win.listen("external-change", () => selected.current?.updates.refresh()),
      win.listen<{mode:string}>("dock-open", ({ payload }) => open(payload.mode === "file")),
      win.listen<{id:number; path:string | null}>("dock-select", ({ payload }) => {
        const project = projects.current.find(item => item.id === payload.id);
        if (project) select(project, payload.path);
      }),
    ];
    if (mac) listeners.push(win.listen("quit-request", () => {
      guard({ scope:"quit", keys:getDirtyKeys(), proceed:() => {
        if (!getDirtyKeys().length) void windowEdited(false, true).catch(setError);
      } });
    }));
    const show = (event: Event) => setError((event as CustomEvent).detail);
    window.addEventListener("file-error", show);
    return () => { for (const listener of listeners) void listener.then(stop => stop()); window.removeEventListener("file-error", show); };
  }, [open, select, guard]);
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(undefined), 3600);
    return () => clearTimeout(timer);
  }, [error]);
  useEffect(() => {
    const change = () => setSystem(navigator.language);
    const sync = (e:StorageEvent) => { if (e.key === "language") setLocale(e.newValue || "system"); };
    window.addEventListener("storage", sync);
    window.addEventListener("languagechange", change);
    return () => { window.removeEventListener("languagechange", change); window.removeEventListener("storage", sync); };
  }, []);
  useLayoutEffect(() => {
    document.documentElement.lang = t("name") === "简策" ? "zh-CN" : "en";
  }, [t]);

  const collection = useMemo<Collection>(() => ({
    items: projects.current, active: opened?.project, select, close, add: () => open(false, "current"),
  }), [opened, select, close, open]);
  const changeLocale = useCallback((value: string) => {
    localStorage.setItem("language", value);
    setLocale(value);
  }, []);

  return <Language.Provider value={t}>
    <Workbench key={opened?.project.id} documents={documents} project={opened?.project} incoming={opened} open={open} submitPath={submitPath} error={error}
      collection={collection} locale={locale} changeLocale={changeLocale} guard={guard} />
    {request && <UnsavedDialog request={request} cancel={() => setRequest(undefined)} />}
  </Language.Provider>;
}

function Workbench({ documents, project, incoming, open, submitPath, error, locale, changeLocale, collection, guard }: {
  guard: GuardClose;
  documents:React.RefObject<Tab[]>; project?: Project; incoming?: { paths:string[]; destination?:Destination; focusPath?:string; line?:number };
  open: (file?: boolean, mode?: OpenMode) => void; submitPath: (raw: string) => Promise<void>; error: unknown; collection: Collection;
  locale: string; changeLocale: (value: string) => void;
}) {
  const t = useMessages();
  const shortcut = useShortcuts();
  const theme = useWindowTheme();
  const drawerSide = useDrawerSide();
  const [saved] = useState(() => {
    const view = project && views.get(project) || restore(project);
    return project && !project.file ? { ...view, session:withWindowDocuments(view.session, documents.current, project) } : view;
  });
  const [state, dispatch] = useReducer((session: typeof saved.session, action: Action) =>
    reduceWorkspace(session, action, project), saved.session);
  const tabAction = useCallback((action: Action) => {
    if (!project || !["close", "others", "closeRight", "closeAll"].includes(action.type)) {
      dispatch(action);
      return;
    }
    const dirty = new Set(getDirtyKeys());
    if (!dirty.size) return dispatch(action);
    const remaining = reduce(state, action).tabs;
    const remainingIds = new Set(remaining.map(tab => tab.id));
    // Absolute document tabs follow the active workspace. Only relative
    // folder tabs in inactive workspaces are independently still open.
    for (const other of collection.items) {
      if (other === project || other.file) continue;
      for (const tab of views.get(other)?.session.tabs ?? []) {
        if (tab.kind === "file" && !isExternal(tab.page.path)) dirty.delete(absolutePath(other, tab.page.path));
      }
    }
    const keys = new Set<string>();
    for (const tab of state.tabs) {
      if (tab.kind !== "file" || remainingIds.has(tab.id)) continue;
      const key = absolutePath(project, tab.page.path);
      if (dirty.has(key) && !hasOtherOpenTab(remaining, tab, project)) keys.add(key);
    }
    guard({ scope:"tabs", keys:[...keys], proceed:() => dispatch(action) });
  }, [project, guard, state, collection.items]);
  async function trashPath(path: string, isDir: boolean) {
    if (!project || project.file) return false;
    const keys = dirtyKeysUnderPath(project, path, isDir);
    // Don't lose unsaved edits if the user cancels the subsequent native dialog.
    if (keys.length) {
      const proceed = await new Promise<boolean>(resolve => guard({
        scope:"tabs", keys, deferDiscard:true, proceed:() => resolve(true), onCancel:() => resolve(false),
      }));
      if (!proceed) return false;
    }
    try {
      const trashed = await trashEntry(project.id, path);
      if (!trashed) return false;
      discardDraftsUnderPath(project, trashed.path, trashed.isDir);
      dispatch({ type:"removePath", ...trashed });
      project.updates.refresh();
      return true;
    } catch {
      window.dispatchEvent(new CustomEvent("file-error", { detail:"trashFailed" }));
      return false;
    }
  }
  const tab = activeTab(state);
  const dual = state.tabs.some(item => item.group === 1);
  const [sidebar, setSidebar] = useState(saved.sidebar);
  const [tree, setTree] = useState<HTMLDivElement | null>(null);
  const [finder, setFinder] = useState<"files" | "content">();
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [pathOpen, setPathOpen] = useState(false);
  const [recentMenu, setRecentMenu] = useState<HistoryEntry[]>([]);
  const [changes, setChanges] = useState<Change[]>([]);
  const [gitError, setGitError] = useState<unknown>();
  const [repository, setRepository] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [updateState, setUpdateState] = useState<UpdateState>({ status: "idle" });
  const [updateOpen, setUpdateOpen] = useState(false);
  const autoInstallRef = useRef(createAutoInstallTracker());
  const hasUnsavedForUpdate = useDirtyKeys().size > 0;
  useEffect(() => {
    void setUnsavedState(hasUnsavedForUpdate).catch(() => {});
  }, [hasUnsavedForUpdate]);
  useEffect(() => {
    const win = getCurrentWindow();
    return startUpdateLifecycle<UpdateState>({
      getState: getUpdateState,
      check: checkUpdate,
      subscribe: cb => win.listen<UpdateState>("kit-update-state", ({ payload }) => cb(payload)),
      onState: next => {
        setUpdateState(next);
        if (autoInstallRef.current.shouldTriggerInstall(next)) {
          void installUpdate().catch(detail => {
            autoInstallRef.current.disarm();
            window.dispatchEvent(new CustomEvent("file-error", { detail }));
          });
        }
        if (shouldAutoCloseUpdateModal(next)) {
          setUpdateOpen(false);
        }
      },
    });
  }, []);
  const reload = project?.updates.refresh;
  const folder = !!project && !project.file;
  const view = useRef(saved);
  const exitReview = useCallback((group: Group) => {
    const remaining = state.tabs.some(item => item.group === group && item.kind !== "review");
    dispatch({ type: "exitReview", group });
    if (!remaining) setSidebar(true);
  }, [state.tabs]);
  const actions = useGitActions(project, changes, gitError,
    repository && (activeTab(state, 0)?.kind === "review" || activeTab(state, 1)?.kind === "review"));
  const titlebar = useRef<HTMLElement>(null);
  const [maximized, setMaximized] = useState(false);
  const winControls = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const syncDrawerWidth = useCallback((next: number) => {
    bodyRef.current?.style.setProperty("--drawer-width", `${next}px`);
  }, []);
  useLayoutEffect(() => {
    const win = getCurrentWindow();
    return setupWindowChrome(titlebar.current!, {
      minimize:() => win.minimize(), toggleMaximize:() => win.toggleMaximize(),
      isMaximized:async () => {
        const value = await win.isMaximized();
        if (!mac) setMaximized(value);
        return value;
      },
      syncSnapButton,
      onSnapState:cb => win.listen<Parameters<typeof cb>[0]>("win-max-state", ({ payload }) => cb(payload)),
      isFullscreen:() => win.isFullscreen(), close:() => win.close(),
      onResized:callback => win.onResized(callback),
      onFocusChanged:callback => win.onFocusChanged(({payload}) => callback(payload)),
    }, winControls.current);
  }, [dual]);
  useDrops(dispatch);
  useLayoutEffect(() => {
    if (incoming?.focusPath) {
      setFinder(undefined);
      setSwitcherOpen(false);
      setPathOpen(false);
      setSettingsOpen(false);
      const session = view.current.session;
      const path = incoming.focusPath;
      const tabs = session.tabs.filter(item => item.kind === "file" && (item.page.path === path ||
        project && absolutePath(project, item.page.path) === absolutePath(project, path)));
      const target = activeTab({ ...session, tabs });
      if (target) {
        dispatch({ type:"keep", id:target.id });
        dispatch({ type:"focus", id:target.id });
      } else dispatch({ type:"open", path:incoming.focusPath });
      return;
    }
    if (!incoming?.paths.length) return;
    setFinder(undefined);
    setSwitcherOpen(false);
    setPathOpen(false);
    setSettingsOpen(false);
    incoming.paths.forEach((path, index) => dispatch({ type:"open", path,
      line:index === 0 ? incoming.line : undefined,
      destination:index === 0 ? incoming.destination : undefined }));
  }, [incoming]);

  useLayoutEffect(() => {
    view.current = { session: state, sidebar };
    if (project) {
      views.set(project, view.current);
      documents.current = windowDocuments(project, state);
    }
  }, [state, sidebar, project]);
  const lastDock = useRef<string | null>(null);
  useEffect(() => {
    if (!project) return;
    const active = tab?.kind === "file" ? tab.page.path : null;
    const paths = new Set(active ? [active] : []);
    for (const item of state.tabs) if (item.kind === "file") paths.add(item.page.path);
    const zh = t("name") === "简策";
    const files = [...paths];
    const key = JSON.stringify([project.id, active, files, zh]);
    if (lastDock.current === key) return;
    lastDock.current = key;
    void updateDock(project.id, files, active, zh).catch(() => {
      if (lastDock.current === key) lastDock.current = null;
    });
  }, [project, state.tabs, tab, t]);
  useEffect(() => {
    const label = tab?.kind === "review" ? t("review") : tab?.page.path.split(/[\\/]/).pop() || project?.name;
    document.title = label ? label + " — " + t("name") : t("name");
    void getCurrentWindow().setTitle(document.title);
  }, [tab, project, t]);
  useEffect(() => {
    try {
      void getCurrentWindow().setTheme(theme === "system" ? null : theme).catch(() => {});
    } catch {
      // Ignore outside Tauri runtime (e.g., plain browser or tests).
    }
  }, [theme]);
  useEffect(() => {
    if (!project) return;
    const timer = window.setTimeout(() => remember(project.root, view.current), 180);
    return () => clearTimeout(timer);
  }, [project, state, sidebar]);
  useEffect(() => {
    if (!project) return;
    let timer: number;
    const save = () => remember(project.root, view.current);
    const soon = (event: Event) => {
      if (!(event.target instanceof Element) || !event.target.closest(
        ".reader, .multi-file-diff, .file-preview-virtualizer, .diff-render-surface, .scroll-view")) return;
      clearTimeout(timer);
      timer = window.setTimeout(save, 500);
    };
    window.addEventListener("pagehide", save);
    document.addEventListener("scroll", soon, { capture: true, passive: true });
    return () => {
      clearTimeout(timer);
      save();
      window.removeEventListener("pagehide", save);
      document.removeEventListener("scroll", soon, true);
    };
  }, [project]);
  useEffect(() => {
    if (!project) return;
    let active = true;
    let running = false;
    let queued = false;
    async function checkGit() {
      if (!project || project.file) return;
      if (running) { queued = true; return; }
      running = true;
      do {
        queued = false;
        try {
          const items = await gitChanges(project.id);
          if (active) { setRepository(true); setChanges(items); setGitError(undefined); }
        } catch (reason) {
          if (active) {
            setChanges([]);
            if (reason === "noGit" || reason === "noRepo") { setRepository(false); dispatch({ type:"removeReviews" }); }
            else { setRepository(true); setGitError(reason); }
          }
        }
      } while (active && queued);
      running = false;
    }
    void checkGit();
    const stop = project.updates.subscribe(checkGit);
    let timer: number | undefined;
    const resume = () => {
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(project.updates.refresh, 80);
    };
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      active = false;
      stop();
      window.clearTimeout(timer);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [project]);
  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      if (finder || switcherOpen || pathOpen || settingsOpen || updateOpen) return;
      const action = matchShortcut(e, "app");
      switch (action) {
        case "nextTab": case "prevTab": {
          if (!tab) return;
          const tabs = stripTabs(state, tab.group, repository);
          const index = (tabs.indexOf(tab) + (action === "prevTab" ? -1 : 1) + tabs.length) % tabs.length;
          const target = tabs[index];
          dispatch(target.kind === "review" ? { type:"review", group:tab.group } : { type:"focus", id:target.id });
          break;
        }
        case "leftGroup": case "rightGroup": {
          const target = activeTab(state, action === "leftGroup" ? 0 : 1);
          if (target) dispatch({ type:"focus", id:target.id });
          else if (tab && action === "rightGroup") dispatch({ type:"split", id:tab.id });
          break;
        }
        case "quick": case "newTab": if (project) setFinder("files"); else open(true); break;
        case "switcher": setSwitcherOpen(true); break;
        case "newWindow": void newWindow(); break;
        case "closeWindow": void getCurrentWindow().close(); break;
        case "search": if (!folder) return; setFinder("content"); break;
        case "openFile": open(true); break;
        case "openFolder": open(); break;
        case "close":
          if (tab?.kind === "review") exitReview(tab.group);
          else if (tab) tabAction({ type:"close", id:tab.id });
          else void getCurrentWindow().close();
          break;
        case "sidebar": if (!folder) return; setSidebar(old => !old); break;
        case "reopen": dispatch({ type:"restore" }); break;
        case "split": dispatch({ type:"toggle" }); break;
        case "refresh": reload?.(); break;
        case "git":
          if (!folder || !repository) return;
          if (tab?.kind === "review") exitReview(tab.group);
          else dispatch({ type:"review", group:tab?.group ?? 0 });
          break;
        default: return;
      }
      e.preventDefault();
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [open, project, state, tab, tabAction, reload, finder, switcherOpen, pathOpen, folder, repository, settingsOpen, updateOpen, exitReview]);

  const brand = <div className="app-brand" data-tauri-drag-region>
    <BrandMark /><span>{t("name")}</span>
  </div>;
  const folders = collection.items.filter(item => !item.file);
  const workspaceSwitcher = folders.length > 0 && <Menu onOpenChange={openedMenu => {
    if (openedMenu) void historyList().then(snap => setRecentMenu(snap.recent.slice(0, 5)), () => setRecentMenu([]));
  }}>
    <Tooltip label={collection.active?.root ?? t("switch")}>
      <MenuTrigger className="workspace-pill" aria-label={t("switch")} render={<Button size="sm" variant="ghost-muted" />}>
        <Folder /><span>{collection.active?.name}</span><ChevronDown />
      </MenuTrigger>
    </Tooltip>
    <MenuPopup align="start" className="crumb-menu workspace-menu">
      <div className="git-menu-title">{t("openedSection")}</div>
      {folders.map(item => <MenuItem key={item.id} title={item.root} onClick={() => collection.select(item)}>
        <Folder /><span className="workspace-item-name">{item.name}</span>{item === collection.active && <Check className="ml-auto" />}
      </MenuItem>)}
      {recentMenu.length > 0 && <>
        <div className="git-menu-separator" />
        <div className="git-menu-title">{t("recentSection")}</div>
        {recentMenu.map(entry => <MenuItem key={entry.path} title={entry.path}
          onClick={() => void historyActivate({ kind:"recent", path:entry.path })
            .catch(detail => window.dispatchEvent(new CustomEvent("file-error", { detail })))}>
          {entry.folder ? <Folder /> : <File />}<span className="workspace-item-name">{entry.name}</span>
        </MenuItem>)}
      </>}
      <div className="git-menu-separator" />
      <MenuItem onClick={() => setSwitcherOpen(true)}><History /><span>{t("switcher")}</span><kbd className="ml-auto">{shortcut("switcher")}</kbd></MenuItem>
      <MenuItem onClick={collection.add}><Plus /><span>{t("addProject")}</span></MenuItem>
      {collection.active && folders.length > 1 && <MenuItem onClick={() => collection.close(collection.active!)}><X /><span>{t("closeProject")}</span></MenuItem>}
    </MenuPopup>
  </Menu>;
  const DrawerIcon = drawerSide === "left" ? PanelLeft : PanelRight;
  const updateTrig = describeUpdateTrigger(updateState);
  const updateBtnClass = [
    "kit-icon-btn",
    "kit-update-btn",
    "ghost",
    (updateTrig.tone === "ready" || updateTrig.tone === "restart_required") && "is-ready",
    updateTrig.tone === "paused" && "is-paused",
    updateTrig.tone === "error" && "is-error",
    updateTrig.tone === "downloading" && updateTrig.spinning && "is-indeterminate",
    updateTrig.tone === "installing" && "is-installing",
  ].filter(Boolean).join(" ");
  const updateTooltip = updateState.status === "available"
    ? `${t("updateAvailable")} · v${updateState.version}`
    : updateState.status === "downloading"
      ? `${t("downloadingUpdate")}${updateTrig.percent !== null ? ` · ${updateTrig.percent}%` : ""}`
      : updateState.status === "paused"
        ? `${t("downloadPaused")}${updateTrig.percent !== null ? ` · ${updateTrig.percent}%` : ""}`
        : updateState.status === "ready"
          ? `${t("updateReady")} · v${updateState.version}`
          : updateState.status === "installing"
            ? t("installingUpdate")
            : updateState.status === "restart_required"
              ? t("restartRequiredTitle")
              : updateState.status === "error"
                ? t("updateTitle")
                : t("viewUpdate");
  const layoutTools = <>
    <div className="kit-toolbar pane-tools" data-tauri-drag-region>
      {folder && <Tooltip label={t("sidebar") + " · " + shortcut("sidebar")}>
        <button type="button" className="kit-icon-btn ghost" aria-label={t("sidebar")}
          aria-pressed={sidebar} aria-expanded={sidebar}
          onClick={() => setSidebar(value => !value)}><DrawerIcon /></button>
      </Tooltip>}
      {tab && <Tooltip label={t(dual ? "merge" : "split") + " · " + shortcut("split")}>
        <button type="button" className="kit-icon-btn ghost" aria-label={t(dual ? "merge" : "split")}
          onClick={() => dispatch({ type:"toggle" })}>{dual ? <PanelRightClose /> : <Columns2 />}</button>
      </Tooltip>}
      {updateTrig.visible && <Tooltip label={updateTooltip}>
        <button type="button" className={updateBtnClass} aria-label={updateTooltip}
          onClick={() => setUpdateOpen(true)}>
          <ArrowDownToLine />
          {updateTrig.showRing && <svg className="kit-update-ring" viewBox="0 0 24 24" aria-hidden="true">
            <circle className="kit-update-ring-track" cx="12" cy="12" r="10.25" />
            <circle className="kit-update-ring-fill" cx="12" cy="12" r="10.25"
              strokeDasharray={updateTrig.ringDasharray} strokeDashoffset={updateTrig.ringOffset} />
          </svg>}
          {updateTrig.showDot && <span className="kit-update-dot" aria-hidden="true" />}
        </button>
      </Tooltip>}
      <Tooltip label={t("settings")}>
        <button type="button" className="kit-icon-btn ghost" aria-label={t("settings")}
          aria-expanded={settingsOpen} onClick={() => setSettingsOpen(true)}><Settings2 /></button>
      </Tooltip>
    </div>
    <div ref={winControls} className="kit-win-controls" data-win-controls hidden>
      <button className="kit-win-btn" type="button" data-win-min aria-label={t("minimize")}>
        <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 5h7" /></svg>
      </button>
      <button className="kit-win-btn" type="button" data-win-max aria-label={t(maximized ? "restore" : "maximize")}>
        <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 1.5h7v7h-7z" /></svg>
      </button>
      <button className="kit-win-btn kit-win-close" type="button" data-win-close aria-label={t("closeWindow")}>
        <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 2l6 6M8 2L2 8" /></svg>
      </button>
    </div>
  </>;
  function pane(group:Group) {
    const visible = activeTab(state, group);
    const current = !tab || visible === tab;
    const rightmost = !dual || group === 1;
    const drawerPane = drawerSide === "left" ? group === 0 : rightmost;
    const hasDrawer = drawerPane && folder && sidebar;
    const focus = () => {
      if (visible && !current) dispatch({ type:"focus", id:visible.id });
    };
    const navigate = (path:string) => dispatch({ type:"open", path, destination:{ group } });
    const leftPaneWidth = drawerSide === "left"
      ? `clamp(calc(var(--drawer-width) + var(--left-min)), calc(var(--drawer-width) + (100% - var(--drawer-width)) * ${state.ratio} / 100), calc(100% - var(--right-min)))`
      : `clamp(var(--left-min), calc((100% - var(--drawer-width)) * ${state.ratio} / 100), calc(100% - var(--drawer-width) - var(--right-min)))`;
    const drawerClass = hasDrawer ? (drawerSide === "left" ? " has-drawer-left" : " has-drawer-right") : "";
    return <section className={"pane" + (current ? " current" : "") + drawerClass} data-group={group}
      style={dual && !group ? { width: leftPaneWidth } : undefined}
      onPointerDownCapture={e => { if (e.button === 0 && !(e.target as Element).closest(".tab,.pane-tools,.kit-win-controls")) focus(); }}
      onFocusCapture={e => { if (!(e.target as Element).closest(".tab,.pane-tools,.kit-win-controls,.tab-menu,[role=menu]")) focus(); }}>
      <header ref={group === 0 ? titlebar : undefined} className={"titlebar kit-bar" + (group === 0 ? " traffic" : "")} data-tauri-drag-region>
        {group === 0 && <>{brand}{workspaceSwitcher}</>}
        <TabStrip group={group} current={visible} project={project} tabs={stripTabs(state, group, folder && repository)}
          dirty={changes.length > 0} dual={dual} canRestore={!!state.closed.length} dispatch={tabAction} onExitReview={exitReview} />
        <Menu>
          <Tooltip label={t("addTab")}>
            <MenuTrigger aria-label={t("addTab")} render={<Button className="add-tab shrink-0" size="icon-xs" variant="ghost-muted" />}><Plus className="size-3.5" /></MenuTrigger>
          </Tooltip>
          <MenuPopup align="start" sideOffset={6} className="crumb-menu" finalFocus={false}>
            {project && <MenuItem onClick={() => setFinder("files")}><Search /><span>{t("quick")}</span><kbd className="ml-auto">{shortcut("quick")}</kbd></MenuItem>}
            {folder && <MenuItem onClick={() => setFinder("content")}><TextSearch /><span>{t("search")}</span><kbd className="ml-auto">{shortcut("search")}</kbd></MenuItem>}
            <MenuItem onClick={() => open(true)}><FilePlus2 /><span>{t("openFile")}</span><kbd className="ml-auto">{shortcut("openFile")}</kbd></MenuItem>
            <MenuItem onClick={() => open()}><FolderOpen /><span>{t("open")}</span><kbd className="ml-auto">{shortcut("openFolder")}</kbd></MenuItem>
            <MenuItem onClick={() => setPathOpen(true)}><TextCursorInput /><span>{t("openPath")}</span></MenuItem>
            <div className="mx-2 my-1 border-t" />
            <MenuItem onClick={() => void newWindow()}><AppWindow /><span>{t("newWindow")}</span><kbd className="ml-auto">{shortcut("newWindow")}</kbd></MenuItem>
          </MenuPopup>
        </Menu>
        {rightmost && layoutTools}
      </header>
      {visible && project ? visible.kind === "review" ? repository &&
        <Suspense fallback={<div className="message">{t("loading")}</div>}>
          <DiffWorkspace project={project} collection={collection} current={current} tab={visible} changes={changes}
            gitError={gitError} actions={actions} tree={tree} sidebar={sidebar} dispatch={dispatch}
            onOpenCommit={() => { setSidebar(true); actions.requestFocusCommit(); }} onExitReview={() => exitReview(group)} />
        </Suspense>
        : <Suspense fallback={<><div className="file-subheader" aria-hidden="true" /><div className="message">{t("loading")}</div></>}>
            <FilePreviewPanel key={visible.id} project={project} page={visible.page} current={current} navigate={navigate}
              scope={visible.kind === "diff" ? visible.scope : undefined} staged={visible.kind === "diff" ? visible.staged : undefined} />
          </Suspense>
        : <div className="empty">
            {!project && <><BrandMark /><h1>{t("name")}</h1></>}
            {folder ? <button className="open-folder" onClick={() => setFinder("files")}><Search />{t("quick")}<kbd>{shortcut("quick")}</kbd></button>
              : <button className="open-folder" onClick={() => open(true)}><FilePlus2 />{t("openFile")}<kbd>{shortcut("openFile")}</kbd></button>}
            {!folder && <button className="open-folder" onClick={() => open()}><FolderOpen />{t("open")}<kbd>{shortcut("openFolder")}</kbd></button>}
            {!folder && <button className="open-folder" onClick={() => setPathOpen(true)}><TextCursorInput />{t("openPath")}</button>}
          </div>}
    </section>;
  }

  return <div className={"workbench" + (mac ? " is-mac" : "")}>
    {settingsOpen && <Suspense fallback={null}><SettingsDialog locale={locale} theme={theme} updateState={updateState} onCheckUpdate={() => checkUpdate(false)} onOpenUpdate={() => { setSettingsOpen(false); setUpdateOpen(true); }} changeLocale={changeLocale} close={() => setSettingsOpen(false)} /></Suspense>}
    {updateOpen && <Suspense fallback={null}><UpdateDialog state={updateState} currentVersion={appVersion} onClose={() => { if (updateState.status !== "installing") setUpdateOpen(false); }} onStartAutoInstall={() => { autoInstallRef.current.arm(); void downloadUpdate().catch(detail => { autoInstallRef.current.disarm(); window.dispatchEvent(new CustomEvent("file-error", { detail })); }); }} onResume={() => void downloadUpdate().catch(detail => window.dispatchEvent(new CustomEvent("file-error", { detail })))} onPause={() => { autoInstallRef.current.disarm(); void pauseUpdate().catch(detail => window.dispatchEvent(new CustomEvent("file-error", { detail }))); }} onCancel={() => { autoInstallRef.current.disarm(); void cancelUpdate().catch(detail => window.dispatchEvent(new CustomEvent("file-error", { detail }))); }} onInstall={() => void installUpdate().catch(detail => window.dispatchEvent(new CustomEvent("file-error", { detail })))} onRetryCheck={() => void checkUpdate(false).catch(detail => window.dispatchEvent(new CustomEvent("file-error", { detail })))} onOpenReleases={url => void openReleasePage(url).catch(detail => window.dispatchEvent(new CustomEvent("file-error", { detail })))} /></Suspense>}
    {switcherOpen && <Suspense fallback={null}><Switcher close={() => setSwitcherOpen(false)} onOpenPath={submitPath} /></Suspense>}
    {pathOpen && <Suspense fallback={null}><OpenPathDialog folder={folder} submit={submitPath} close={() => setPathOpen(false)} /></Suspense>}
    {project && finder && <Suspense fallback={null}><Finder id={project.id} group={tab?.group ?? 0} tabs={project.file ? state.tabs : undefined} content={finder === "content"} dispatch={dispatch} close={() => setFinder(undefined)} onOpenPath={finder === "files" ? submitPath : undefined} /></Suspense>}
    {error != null && <div className="notice file-error">{errorMessage(t, error)}</div>}
    <div ref={bodyRef} className="body">
      <main className="content">
        <div className={dual ? "split dual" : "split"}>
          {pane(0)}
          {dual && <Divider value={state.ratio} min={20} max={80} percent side={drawerSide} set={ratio => dispatch({ type:"resize", ratio })} />}
          {dual && pane(1)}
        </div>
      </main>
      {folder && <FileExplorerPane open={sidebar} side={drawerSide} mode={tab?.kind === "review" ? "diff" : "files"} onWidthChange={syncDrawerWidth}>
        {tab?.kind === "review" ? <div className="file-explorer-content" ref={setTree} /> :
          <Suspense fallback={<div className="message small">{t("loading")}</div>}>
            <FileBrowserPanel project={project} changes={changes}
              onRenamePath={entry => {
                renameDraftPaths(project, entry.oldPath, entry.newPath, entry.isDir);
                dispatch({ type:"renamePath", ...entry });
              }}
              onTrashPath={trashPath}
              selected={tab?.kind === "file" && !isExternal(tab.page.path) ? tab.page.path : undefined}
              dispatch={dispatch} t={t} otherGroup={tab ? other(tab.group) : undefined} />
          </Suspense>}
      </FileExplorerPane>}
    </div>
  </div>;
}

function Divider({ value, min, max, percent, side, set }: {
  value: number; min: number; max: number; percent?: boolean; side: DrawerSide; set: (value: number) => void;
}) {
  const t = useMessages();
  const change = (next: number) => set(Math.min(max, Math.max(min, next)));
  return <div className="divider" tabIndex={0} role="separator" aria-label={t("resize")} aria-orientation="vertical"
    aria-valuenow={value} aria-valuemin={min} aria-valuemax={max}
    onDoubleClick={() => set(percent ? 50 : 236)}
    onKeyDown={e => {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") change(value + (e.key === "ArrowLeft" ? -1 : 1) * (percent ? 3 : 12));
    }}
    onPointerDown={e => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); }}
    onPointerMove={e => {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const parent = e.currentTarget.parentElement!;
      const box = parent.getBoundingClientRect();
      const drawerWidth = parseFloat(getComputedStyle(parent).getPropertyValue("--drawer-width")) || 0;
      const usable = Math.max(1, box.width - drawerWidth);
      const offset = side === "left" ? drawerWidth : 0;
      change((e.clientX - box.left - offset) * (percent ? 100 / usable : 1));
    }} />;
}
