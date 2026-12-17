import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { Tabs } from "@base-ui/react/tabs";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { SidebarGroup, SidebarHeader } from "~/components/ui/sidebar";
import { Tooltip } from "~/components/ui/tooltip";
import { CollectionBar, type Collection } from "./CollectionBar";
import { FolderSurface } from "~/components/files/FolderSurface";
import { hasSource } from "~/components/files/filePreviewMode";
import { Finder } from "./Finder";
import { remember, restore, type Snapshot } from "./session";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Check, ChevronDown, Ellipsis, Search, TextSearch, Columns2, PanelRightClose, FilePlus2, FolderOpen, Settings2, AppWindow, FolderPlus, PanelLeft, Plus, RefreshCw } from "lucide-react";
import { FileBrowserPanel } from "~/components/files/FileBrowserPanel";
import { FileBreadcrumbs } from "~/components/files/FileBreadcrumbs";
import { OpenInPicker } from "~/components/chat/OpenInPicker";
import FilePreviewPanel from "~/components/files/FilePreviewPanel";
import { Changes } from "~/components/diffs/DiffFileTree";
import { useRenderedAppearance, setAppearance, appearance } from "~/hooks/useTheme";
import { canOpen, chooseProject, closeProject, activateProject, newWindow, fileAction, gitChanges, type Change, type Project } from "./bridge";
import { activeTab, inGroup, isExternal, other, reduce, type Destination, type Group } from "./tabs";
import { dropDestination, useDrops } from "./drop";
import { TabStrip } from "./TabStrip";
import { errorMessage, Language, messages, useMessages } from "./i18n";

const mac = /Mac/.test(navigator.platform);
const mod = mac ? "⌘" : "Ctrl+";

type OpenMode = "startup" | "incoming" | "add" | "separate";
type Opened = { project: Project; paths: string[]; destination?: Destination };
const views = new WeakMap<Project, Snapshot>();

export function App() {
  const theme = useRenderedAppearance();
  const [locale, setLocale] = useState(localStorage.getItem("language") ?? "system");
  const [system, setSystem] = useState(navigator.language);
  const t = useMemo(() => messages(locale), [locale, system]);
  const [opened, setOpened] = useState<Opened>();
  const projects = useRef<Project[]>([]);
  const selected = useRef<Project | undefined>(undefined);
  const [error, setError] = useState<unknown>();
  const queue = useRef(Promise.resolve());
  const select = useCallback((project: Project) => {
    selected.current = project;
    setOpened({ project, paths:[] });
    void activateProject(project.id).catch(setError);
  }, []);
  const close = (project: Project) => {
    const index = projects.current.indexOf(project);
    if (index < 0 || projects.current.length === 1) return;
    const rest = projects.current.filter(item => item !== project);
    projects.current = rest;
    void closeProject(project.id).catch(setError);
    if (selected.current === project) select(rest[index] ?? rest[index - 1]);
    else setOpened({ project:selected.current!, paths:[] });
  };
  const open = useCallback(function enqueue(file = false, mode?: OpenMode) {
    queue.current = queue.current.then(async () => {
      const previous = selected.current;
      const source = mode === "startup" || mode === "incoming" ? mode : undefined;
      const next = await chooseProject(previous, file, source, mode === "separate");
      if (!next) return;
      const { project, paths } = next;
      if (next.more) enqueue(false, "incoming");
      if (project !== previous) {
        const items = projects.current;
        const duplicate = items.find(item => item.root === project.root);
        if (duplicate) {
          await closeProject(project.id);
          select(duplicate);
          return;
        }
        if (previous && !mode && !previous.file && !project.file) {
          projects.current = items.map(item => item === previous ? project : item);
          await closeProject(previous.id);
        } else projects.current = [...items, project];
      }
      const destination = project === previous ? dropDestination(next.position) : undefined;
      selected.current = project;
      setOpened({ project, paths, destination });
      setError(next.skipped ? "skipped" : undefined);
    }).catch(setError);
  }, [select]);

  useEffect(() => {
    const win = getCurrentWindow();
    let ready = false;
    const unlisten = win.listen("open-source", () => { if (ready) open(false, "incoming"); });
    void unlisten.then(() => { ready = true; open(false, "startup"); });
    const fullscreen = () => { if (mac) void win.isFullscreen().then(value =>
      document.documentElement.classList.toggle("is-fullscreen", value)); };
    fullscreen();
    window.addEventListener("resize", fullscreen);
    const show = (event: Event) => setError((event as CustomEvent).detail);
    window.addEventListener("file-error", show);
    return () => { window.removeEventListener("resize", fullscreen); void unlisten.then(stop => stop()); window.removeEventListener("file-error", show); };
  }, [open]);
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
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.lang = t("name") === "简策" ? "zh-CN" : "en";
    document.documentElement.style.colorScheme = theme;
  }, [theme, t]);

  return <Language.Provider value={t}>
    <Workbench key={opened?.project.id} project={opened?.project} incoming={opened} open={open} error={error}
      collection={{ items:projects.current, active:opened?.project, select, close, add:() => open(false, "add") }}
      locale={locale} changeLocale={value => { localStorage.setItem("language", value); setLocale(value); }} />
  </Language.Provider>;
}

function Workbench({ project, incoming, open, error, locale, changeLocale, collection }: {
  project?: Project; incoming?: { paths:string[]; destination?:Destination };
  open: (file?: boolean, mode?: OpenMode) => void; error: unknown; collection: Collection;
  locale: string; changeLocale: (value: string) => void;
}) {
  const t = useMessages();
  const [saved] = useState(() => project && views.get(project) || restore(project));
  const grouped = collection.items.length > 1;
  const [state, dispatch] = useReducer(reduce, saved.session);
  const tab = activeTab(state);
  const dual = state.tabs.some(item => item.group === 1);
  const [sidebar, setSidebar] = useState(saved.sidebar);
  const [width, setWidth] = useState(saved.width);
  const [finder, setFinder] = useState<"files" | "content">();
  const [git, setGit] = useState(false);
  const [changes, setChanges] = useState<Change[]>([]);
  const [gitError, setGitError] = useState<unknown>();
  const [repository, setRepository] = useState(false);
  const reload = project?.updates.refresh;
  const folder = project && !project.file;
  useDrops(dispatch);
  useLayoutEffect(() => {
    if (!incoming?.paths.length) return;
    setFinder(undefined);
    incoming.paths.forEach((path, index) => dispatch({ type:"open", path,
      destination:index === 0 ? incoming.destination : undefined }));
  }, [incoming]);

  const view = useRef(saved);
  useLayoutEffect(() => {
    view.current = { session: state, sidebar, width };
    if (project) views.set(project, view.current);
  }, [state, sidebar, width, project]);
  useEffect(() => {
    const label = tab?.page.path.split(/[\\/]/).pop() || project?.name;
    document.title = label ? label + " — " + t("name") : t("name");
    void getCurrentWindow().setTitle(document.title);
  }, [tab, project, t]);
  useEffect(() => {
    if (!project) return;
    const timer = window.setTimeout(() => remember(project.root, view.current), 180);
    return () => clearTimeout(timer);
  }, [project, state, width, sidebar]);
  useEffect(() => {
    if (!project) return;
    let timer: number;
    const save = () => remember(project.root, view.current);
    const soon = () => { clearTimeout(timer); timer = window.setTimeout(save, 200); };
    window.addEventListener("pagehide", save);
    document.addEventListener("scroll", soon, true);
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
            if (reason === "noGit" || reason === "noRepo") { setRepository(false); setGit(false); }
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
      if (e.isComposing || e.defaultPrevented || e.altKey || finder) return;
      if (e.ctrlKey && e.key === "Tab" && tab) {
        const tabs = inGroup(state, tab.group);
        const index = (tabs.indexOf(tab) + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length;
        dispatch({ type: "focus", id: tabs[index].id });
      } else if (mac ? e.metaKey : e.ctrlKey) {
        switch (e.key.toLowerCase()) {
          case "1": case "2": {
            const target = activeTab(state, e.key === "1" ? 0 : 1);
            if (target) dispatch({ type:"focus", id:target.id });
            else if (tab && e.key === "2") dispatch({ type:"split", id:tab.id });
            break;
          }
          case "p": if (!project) open(true); else setFinder("files"); break;
          case "n": void newWindow(); break;
          case "f": if (!e.shiftKey || !folder) return; setFinder("content"); break;
          case "o": open(!e.shiftKey); break;
          case "w": if (tab) dispatch({ type: "close", id: tab.id }); break;
          case "b": setSidebar(old => !old); break;
          case "t": if (e.shiftKey) dispatch({ type: "restore" }); else if (project) setFinder("files"); else open(true); break;
          case "\\": dispatch({ type: "toggle" }); break;
          case "r": reload?.(); break;
          default: return;
        }
      } else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [open, project, state, tab, reload, finder, folder]);

  function pane(group:Group) {
    const visible = activeTab(state, group);
    const current = !tab || visible === tab;
    const first = group === 0 && (!folder || !sidebar);
    const focus = () => {
      if (visible && !current) dispatch({ type:"focus", id:visible.id });
    };
    const navigate = (path:string, folder:boolean) => {
      if (folder && visible?.kind === "folder" && !visible.pinned) {
        dispatch({type:"navigate", id:visible.id, path});
      } else dispatch({type:"open", path, folder, destination:{group}});
    };
    return <section className={"pane" + (current ? " current" : "")} data-group={group}
      style={dual && !group ? {width:"clamp(var(--left-min), " + state.ratio + "%, 100% - var(--right-min))"} : undefined}
      onPointerDownCapture={e => { if (e.button === 0 && !(e.target as Element).closest(".tab,.pane-tools")) focus(); }}
      onFocusCapture={e => { if (!(e.target as Element).closest(".tab,.pane-tools,.tab-menu,[role=menu]")) focus(); }}>
      <header className={"titlebar" + (first ? " traffic" : "")} data-tauri-drag-region>
        {first && folder && <Tooltip label={t("sidebar")}><button className="panel-toggle" aria-label={t("sidebar")}
          onClick={() => setSidebar(true)}><PanelLeft /></button></Tooltip>}
        <TabStrip group={group} current={visible} project={project} tabs={inGroup(state,group)}
          dual={dual} canRestore={!!state.closed.length} dispatch={dispatch} />
        <Menu>
          <MenuTrigger title={t("addTab")} aria-label={t("addTab")} render={<Button className="add-tab shrink-0" size="icon-xs" variant="ghost-muted" />}>
            <Plus className="size-3.5" />
          </MenuTrigger>
          <MenuPopup align="start" sideOffset={6} className="crumb-menu" finalFocus={false}>
            {folder && <MenuItem onClick={() => dispatch({ type:"open", folder:true, path:"", destination:{ group } })}>
              <FolderOpen />{t("browse")}
            </MenuItem>}
            {project && <MenuItem onClick={() => { focus(); setFinder("files"); }}><Search />{t("quick")}</MenuItem>}
            <MenuItem onClick={() => { focus(); open(true); }}><FilePlus2 />{t("openFile")}</MenuItem>
            <MenuItem onClick={() => open()}><FolderOpen />{t(folder ? "switch" : "open")}</MenuItem>
            {folder && <MenuItem onClick={collection.add}><FolderPlus />{t("addProject")}</MenuItem>}
            <MenuItem onClick={() => open(false, "separate")}><AppWindow />{t("folderWindow")}</MenuItem>
          </MenuPopup>
        </Menu>
        {(!dual || group === 1) && <div className="pane-tools">
          {tab && tab.kind !== "folder" && project && (tab.kind === "diff" || hasSource(tab.page.path)) && <Menu>
            <MenuTrigger aria-label={t("view")} title={t("view")} render={<Button size="icon-sm" variant="ghost-muted" />}><Ellipsis /></MenuTrigger>
            <MenuPopup align="end">
              {(["find","goLine","wrap","larger","smaller","reset"] as const).filter(key => tab.kind === "file" || (key !== "goLine" && key !== "wrap")).map(key =>
                <MenuItem key={key} onClick={() => window.dispatchEvent(new CustomEvent("reader-command", { detail:key }))}>{t(key)}</MenuItem>)}
              {(["path","reveal","open"] as const).map(key => (key !== "open" || canOpen(project, tab.page.path)) &&
                <MenuItem key={key} onClick={() => void fileAction(project, tab.page.path, key)}>{t(key === "open" ? "external" : key)}</MenuItem>)}
            </MenuPopup>
          </Menu>}
          {tab && <Tooltip label={t(dual ? "merge" : "split")}>
            <Button size="icon-sm" variant="ghost-muted" aria-label={t(dual ? "merge" : "split")}
              onClick={() => dispatch({ type:"toggle" })}>{dual ? <PanelRightClose /> : <Columns2 />}</Button>
          </Tooltip>}
          <Menu>
            <MenuTrigger aria-label={t("appearance")} title={t("appearance")} render={<Button size="icon-sm" variant="ghost-muted" />}>
              <Settings2 />
            </MenuTrigger>
            <MenuPopup align="end">
              {(["system","light","dark"] as const).map(value =>
                <MenuItem key={value} onClick={() => setAppearance(value)}>
                  {t(value)}{appearance() === value && <Check className="ml-auto" />}
                </MenuItem>)}
              <div className="mx-2 my-1 border-t" />
              {[["system", t("language") + " · " + t("system")], ["zh-CN", "简体中文"], ["en", "English"]].map(([value, label]) =>
                <MenuItem key={value} onClick={() => changeLocale(value)}>
                  {label}{locale === value && <Check className="ml-auto" />}
                </MenuItem>)}
            </MenuPopup>
          </Menu>
        </div>}
      </header>
      {visible && project && visible.kind !== "diff" && <div className="file-subheader">
        <FileBreadcrumbs project={project} path={visible.page.path}
          navigate={navigate} />
        <OpenInPicker project={project} path={visible.page.path} folder={visible.kind === "folder"} />
      </div>}
      {visible?.kind === "folder" && project ? <FolderSurface key={visible.page.path}
        project={project} directory={visible.page.path} navigate={navigate} />
        : visible && project ? <FilePreviewPanel key={visible.id} project={project} page={visible.page} current={current}
        scope={visible.kind === "diff" ? visible.scope : undefined} staged={visible.kind === "diff" ? visible.staged : undefined} />
          : <div className="empty">
            {!project && <><svg className="brand" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M3 4.5 12 7v13L3 17.5zM12 7l9-2.5v13L12 20M8 6v8.5M16 6v8.5" />
            </svg><h1>{t("name")}</h1></>}
            {folder ? <button className="open-folder" onClick={() => setFinder("files")}><Search />{t("quick")}<kbd>{mod}P</kbd></button>
              : <button className="open-folder" onClick={() => open(true)}><FilePlus2 />{t("openFile")}<kbd>{mod}O</kbd></button>}
            {!folder && <button className="open-folder" onClick={() => open()}><FolderOpen />{t("open")}<kbd>{mod}{mac ? "⇧" : "Shift+"}O</kbd></button>}
          </div>}
    </section>;
  }

  return <div className={"workbench" + (mac ? " is-mac" : "") + (grouped ? " has-collection" : "")}>
    {grouped && <CollectionBar {...collection} />}
    {project && finder && <Finder id={project.id} group={tab?.group ?? 0} tabs={project.file ? state.tabs : undefined} content={finder === "content"} dispatch={dispatch} close={() => setFinder(undefined)} />}
    {error != null && <div className="notice file-error">{errorMessage(t, error)}</div>}
    <div className="body">
      {folder && <>
        <aside data-app-sidebar className="sidebar" style={{ width, maxWidth:dual ? "calc(100% - 430px)" : undefined, display: sidebar ? undefined : "none" }}>
          <div className="project-bar expanded" data-tauri-drag-region>
            <Tooltip label={t("sidebar")}><Button variant="ghost-muted" size="icon-sm" aria-label={t("sidebar")}
              onClick={() => setSidebar(!sidebar)}><PanelLeft /></Button></Tooltip>
            <Menu>
              <MenuTrigger render={<Button variant="ghost" size="sm" className="project" />} aria-label={project.name} title={project.name}>
                {grouped ? <Ellipsis /> : <><span>{project.name}</span><ChevronDown /></>}
              </MenuTrigger>
              <MenuPopup align="start">
                <MenuItem onClick={collection.add}><FolderPlus />{t("addProject")}</MenuItem>
                <MenuItem onClick={() => open(false, "separate")}><AppWindow />{t("folderWindow")}</MenuItem>
                <MenuItem onClick={() => open()}><FolderOpen />{t("switch")}</MenuItem>
                <MenuItem onClick={() => open(true)}><FilePlus2 />{t("openFile")}</MenuItem>
              </MenuPopup>
            </Menu>
          </div>
          <SidebarHeader className="sidebar-nav">
            <Tabs.Root value={git ? "changes" : "files"}
              onValueChange={value => { setGit(value === "changes"); if (value === "changes") reload?.(); }}>
              <Tabs.List>
                <Tabs.Tab value="files">{t("files")}</Tabs.Tab>
                {repository && <Tabs.Tab value="changes">{t("changes")}{!!changes.length && <span className="count">{changes.length}</span>}</Tabs.Tab>}
              </Tabs.List>
            </Tabs.Root>
            {!git && <Tooltip label={t("quick")}>
              <Button size="icon-xs" variant="ghost-muted" aria-label={t("quick")} onClick={() => setFinder("files")}><Search /></Button>
            </Tooltip>}
            {!git && <Tooltip label={t("search")}>
              <Button size="icon-xs" variant="ghost-muted" aria-label={t("search")} onClick={() => setFinder("content")}><TextSearch /></Button>
            </Tooltip>}
            {git && <Tooltip label={t("refresh")}>
              <Button variant="ghost-muted" size="icon-xs" aria-label={t("refresh")} onClick={reload}><RefreshCw /></Button>
            </Tooltip>}
          </SidebarHeader>
          <div style={{ display: git ? "none" : "flex" }} className="min-h-0 flex-1 flex-col">
            <FileBrowserPanel project={project} changes={changes} selected={tab?.kind === "file" && !isExternal(tab.page.path) ? tab.page.path : undefined}
              dispatch={dispatch} t={t} otherGroup={tab ? other(tab.group) : undefined} />
          </div>
          {git && <SidebarGroup className="sidebar-scroll">{gitError ? <div className="message">{errorMessage(t, gitError)}</div>
            : <Changes project={project} changes={changes} tab={tab} t={t} dispatch={dispatch} />}</SidebarGroup>}
        </aside>
        {sidebar && <Divider value={width} min={204} max={450} set={setWidth} />}
      </>}
      <main className="content">
        <div className={dual ? "split dual" : "split"}>
          {pane(0)}
          {dual && <Divider value={state.ratio} min={20} max={80} percent set={ratio => dispatch({ type:"resize", ratio })} />}
          {dual && pane(1)}
        </div>
      </main>
    </div>
  </div>;
}

function Divider({ value, min, max, percent, set }: {
  value: number; min: number; max: number; percent?: boolean; set: (value: number) => void;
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
      const box = e.currentTarget.parentElement!.getBoundingClientRect();
      change((e.clientX - box.left) * (percent ? 100 / box.width : 1));
    }} />;
}
