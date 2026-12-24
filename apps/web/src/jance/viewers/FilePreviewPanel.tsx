import { Component, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CodeViewHandle } from "@pierre/diffs/react";
import { X, Check, ChevronLeft, ChevronRight } from "lucide-react";
import { MenuItem } from "~/components/ui/menu";
import { absolutePath, gitPatch, readFile, readImage, type Preview, type Project } from "../core/bridge";
import { dismissSaveError, getDraft, openDraft, revertDraft, saveDraft, useDraft } from "../core/drafts";
import { errorMessage, saveErrorMessage, useMessages } from "../core/i18n";
import { PierrePool } from "../core/pierrePool";
import type { EditorHandle } from "./EditableSourceView";
import { FileToolbar, type FileTools } from "./FileToolbar";
import { matchShortcut } from "../core/shortcuts";
import type { Comparison, Page } from "../core/tabs";
import { affects } from "../core/updates";
import { hasSource, isDocumentKind, previewKind, type PreviewKind } from "../core/fileKind";
import { findCell, safeDiagram } from "./filePreviewMode";
import { ExternalPreview } from "./ExternalPreview";

const MediaPreview = lazy(() => import("./MediaPreview"));
const DelimitedTablePreview = lazy(() => import("~/components/files/DelimitedTablePreview"));
const MermaidViewer = lazy(() => import("~/components/files/MermaidViewer"));
const DocumentPreview = lazy(() => import("./DocumentPreview"));
const ReadOnlySourcePreview = lazy(() => import("~/components/files/ReadOnlySourcePreview"));
const EditableSourceView = lazy(() => import("./EditableSourceView"));
const SingleDiffPanel = lazy(() => import("../git/SingleDiffPanel"));
const JsonPreview = lazy(() => import("./JsonPreview"));
const MarkdownPreview = lazy(() => import("./MarkdownPreview"));

type Data = Pick<Preview, "plain" | "text" | "nextOffset"> | ArrayBuffer | { patch: string; version: number };
type DiskData = Preview | Exclude<Data, { text: string }>;
type Props = FileTools & { project: Project; page: Page; current: boolean; staged?: boolean; scope?: Comparison };

class PreviewBoundary extends Component<{ children: ReactNode; fallback: ReactNode; text?: string }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidUpdate(previous: Readonly<typeof this.props>) {
    if (this.state.failed && previous.text !== this.props.text) this.setState({ failed: false });
  }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

type SourceViewer = CodeViewHandle<unknown, undefined>;

function goToLine(root: HTMLElement, viewer: SourceViewer | null, lineNumber: number) {
  if (viewer) {
    viewer.scrollTo({ type: "line", id: "source", lineNumber, align: "center", behavior: "instant" });
    viewer.setSelectedLines({ id: "source", range: { start: lineNumber, end: lineNumber } });
    viewer.getInstance()?.render(true);
    return;
  }
  const el = root.querySelector<HTMLElement>("pre.plain");
  if (el?.parentElement) el.parentElement.scrollTop = (lineNumber - 1) * parseFloat(getComputedStyle(el).lineHeight);
}

function Surface({ page, children, mode, zoom, viewer, diff, pendingFind }: {
  page: Page; children: ReactNode; mode: string; zoom: number;
  pendingFind: React.RefObject<boolean>;
  viewer: React.RefObject<SourceViewer | null>;
  diff: React.RefObject<CodeViewHandle<undefined, undefined> | null>;
}) {
  const container = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = container.current?.querySelector<HTMLElement>(".file-preview-virtualizer, .diff-render-surface, .scroll-view");
    if (!el) return;
    const view = (viewer.current ?? diff.current)?.getInstance();
    if (page.position.top && !page.jump) {
      if (view) {
        view.scrollTo({ type: "position", position: page.position.top, behavior: "instant" });
        view.render(true);
      } else el.scrollTop = page.position.top;
    }
    const save = () => { page.position.top = view?.getScrollTop() ?? el.scrollTop; };
    el.addEventListener("scroll", save, { passive: true });
    return () => el.removeEventListener("scroll", save);
  }, [page, mode, viewer, diff]);
  useEffect(() => {
    if (pendingFind.current && viewer.current) {
      pendingFind.current = false;
      viewer.current.openSearch();
    }
    if (!page.jump || !container.current || (!viewer.current && mode !== "plain")) return;
    goToLine(container.current, viewer.current, page.jump);
    delete page.jump;
  }, [page, mode, viewer, pendingFind]);
  return <div ref={container} className="reader" style={{ zoom: zoom / 100 }}>{children}</div>;
}

export default function FilePreviewPanel(props: Props) {
  const t = useMessages();
  const { page, project } = props;
  const kind = props.staged === undefined ? previewKind(page.path) : "text";
  const fallback = <ExternalPreview project={project} path={page.path} />;
  const toolbar = <FileToolbar {...props} path={page.path} />;
  if (kind === "external") return <>{toolbar}{fallback}</>;
  if (kind === "audio" || kind === "video" || isDocumentKind(kind)) {
    return <>{toolbar}<PreviewBoundary fallback={fallback}>
      <Suspense fallback={<div className="message">{t("loading")}</div>}>
        {kind === "audio" || kind === "video" ?
          <MediaPreview kind={kind} {...props} /> : <DocumentPreview kind={kind} {...props} />}
      </Suspense>
    </PreviewBoundary></>;
  }
  return <SourcePanel kind={kind} {...props} />;
}

function SourcePanel({ project, page, current, staged, scope, kind, navigate }: Props & { kind: PreviewKind }) {
  const { id, updates } = project;
  const t = useMessages();
  const [disk, setData] = useState<DiskData>();
  const [error, setError] = useState<unknown>();
  const { path, position } = page;
  const key = staged === undefined && hasSource(path) ? absolutePath(project, path) : "";
  const draft = useDraft(key);
  const [editing, setEditing] = useState(false);
  const editor = useRef<EditorHandle>(null);
  const editable = !!(!error && draft && disk && "text" in disk && disk.editable);
  const data: Data | undefined = draft && (editable || draft.dirty)
    ? { text:draft.text, plain:false, nextOffset:null } : disk;
  const [offset, setOffset] = useState(() => position.pages.at(-1)!);
  const [refresh, setRefresh] = useState(0);
  const [source, setSource] = useState(page.source ?? kind === "json");
  const [expandAll, setExpandAll] = useState<boolean>();
  const [sortKeys, setSortKeys] = useState(false);
  const [actual, setActual] = useState(false);
  const [checker, setChecker] = useState(false);
  const [imageSize, setImageSize] = useState<string>();
  const [wrap, setWrap] = useState(localStorage.getItem("wrap") === "1");
  const [zoom, setZoom] = useState(Number(localStorage.getItem("zoom")) || 100);
  const [prompt, setPrompt] = useState<"find" | "goLine">();
  const [query, setQuery] = useState("");
  const pendingFind = useRef(false);
  const tableFind = useRef<((query: string, previous: boolean) => void) | null>(null);
  const holder = useRef<HTMLDivElement>(null);
  const viewer = useRef<CodeViewHandle<unknown, undefined> | null>(null);
  const diff = useRef<CodeViewHandle<undefined, undefined> | null>(null);
  const svg = kind === "svg";
  const json = kind === "json";
  const table = kind === "csv" || kind === "tsv";
  const canToggle = svg || json || table || kind === "markdown" || kind === "mermaid";
  const fallback = <ExternalPreview project={project} path={path} />;
  useEffect(() => {
    if (page.jump) {
      setSource(true);
      setOffset(0);
    }
  }, [page]);

  function command(name: string) {
    if (name === "edit" && editable) {
      setPrompt(undefined);
      setEditing(!editing);
      return;
    }
    if (name === "save" && draft) {
      void saveDraft(key);
      return;
    }
    if (name === "discard" && draft) {
      revertDraft(key);
      return;
    }
    if (["larger","smaller","reset"].includes(name)) {
      const next = name === "reset" ? 100 : Math.max(70, Math.min(220, zoom + (name === "larger" ? 10 : -10)));
      localStorage.setItem("zoom", String(next));
      setZoom(next);
      return;
    }
    if (name === "wrap") {
      localStorage.setItem("wrap", wrap ? "0" : "1");
      setWrap(!wrap);
    } else if (name === "toggleMode" && canToggle && data && "text" in data && !data.plain) {
      page.source = editing ? false : !source;
      position.top = 0;
      setEditing(false);
      setSource(page.source);
      setPrompt(undefined);
    } else if (name === "find" || name === "goLine") {
      if (editing && editor.current) {
        if (name === "find") editor.current.find();
        else { setQuery(""); setPrompt(name); }
        return;
      }
      const handle = viewer.current ?? diff.current;
      if (name === "find" && handle) { handle.openSearch(); return; }
      if (!data || !("text" in data)) return;
      // Search the full source for graphics and collapsed JSON trees.
      if (name === "find" && !data.plain && (svg || json || kind === "mermaid") && !source) {
        pendingFind.current = true;
        page.source = true;
        position.top = 0;
        setPrompt(undefined);
        setSource(true);
        return;
      }
      if (name === "goLine" && !data.plain) { page.source = true; setSource(true); }
      setQuery("");
      setPrompt(name);
    }
  }
  useEffect(() => {
    const keydown = (e: KeyboardEvent) => {
      if (!current) return;
      if (e.key === "Escape" && editing && !draft?.dirty && !draft?.saving && !e.defaultPrevented && !e.isComposing &&
          e.keyCode !== 229 && !prompt && !document.querySelector("dialog[open], [role=menu], [role=dialog]")) {
        setEditing(false);
        return;
      }
      const name = matchShortcut(e, "reader") ?? matchShortcut(e, "editor");
      if (!name) return;
      e.preventDefault();
      command(name);
    };

    window.addEventListener("keydown", keydown);
    return () => { window.removeEventListener("keydown",keydown); };
  }, [disk, page, position, zoom, wrap, source, svg, json, kind, current, draft, editing, prompt]);

  useEffect(() => updates.subscribe(batch => {
    if (affects(batch, path, staged)) setRefresh(value => value + 1);
  }), [updates, path, staged]);

  useEffect(() => {
    let active = true;
    const savedRevision = getDraft(key)?.lastSavedRevision;
    // Pierre compares item versions. Update it only when the new patch has arrived.
    const result = staged !== undefined ? gitPatch(id, path, staged, scope).then(patch => ({ patch, version: refresh }))
      : kind === "image" ? readImage(id, path) : readFile(id, path, offset);
    result.then(value => {
      if (active) {
        if (key && "text" in value) {
          // An outstanding read can complete after the atomic replace.
          if (savedRevision !== getDraft(key)?.lastSavedRevision) {
            setRefresh(value => value + 1);
            return;
          }
          if (value.editable) openDraft(project, path, value);
          else setEditing(false);
        }
        setError(undefined);
        setData(old => old && "patch" in old && "patch" in value && old.patch === value.patch ? old : value);
      }
    }, reason => {
      if (!active) return;
      if (offset && reason === "read") {
        position.pages = [0];
        position.top = 0;
        setOffset(0);
      } else {
        setEditing(false);
        setError(reason);
      }
    });
    return () => { active = false; };
  }, [id, path, offset, staged, refresh, position, scope, kind, key, project]);

  function turn(next: number | null) {
    if (next === null) position.pages.pop();
    else position.pages.push(next);
    position.top = 0;
    setData(undefined);
    setOffset(position.pages.at(-1)!);
  }

  const zoomLabels = useMemo(() => ({ zoomIn: t("larger"), zoomOut: t("smaller"), reset: t("reset") }), [t]);
  const message = (text: string) => <div className="message">{text}</div>;
  const preview = (!error || draft?.dirty) && data && "text" in data ? data : undefined;
  const rendered = preview && !preview.plain && !source && !editing && !!preview.text;
  const jsonText = rendered && json ? preview.text : undefined;
  const jsonData = useMemo<unknown>(() => {
    if (!jsonText) return;
    try { return JSON.parse(jsonText); } catch { return undefined; }
  }, [jsonText]);
  const toggleActual = () => setActual(value => !value);
  const previewOptions = jsonData !== undefined ? <>
    <MenuItem onClick={() => setExpandAll(value => !value)}>
      {t(expandAll ? "collapseAll" : "expandAll")}
    </MenuItem>
    <MenuItem closeOnClick={false} onClick={() => setSortKeys(value => !value)}>
      {t("sortKeys")}{sortKeys && <Check className="ml-auto" />}
    </MenuItem>
  </> : !error && imageSize && (data instanceof ArrayBuffer || (rendered && svg)) ? <>
    <MenuItem onClick={toggleActual}>{t(actual ? "fitWindow" : "actualSize")}</MenuItem>
    <MenuItem closeOnClick={false} onClick={() => setChecker(value => !value)}>
      {t("checkerboard")}{checker && <Check className="ml-auto" />}
    </MenuItem>
    <MenuItem disabled>{imageSize} · {t(actual ? "actualSize" : "fitWindow")}</MenuItem>
  </> : null;
  const encoding = disk && "encoding" in disk ? disk.encoding : draft?.encoding;
  const eol = disk && "eol" in disk ? disk.eol : draft?.eol;
  const legacyEncoding = encoding === "gb18030" || encoding === "euc-kr" ? encoding.toUpperCase() : undefined;
  const toolbar = <FileToolbar project={project} path={path} navigate={navigate}
    text={preview?.text} pageOnly={!!offset || !!preview?.nextOffset} command={command}
    editing={editable ? editing : undefined} dirty={draft?.dirty} saving={draft?.saving}
    encoding={encoding} eol={eol} previewOptions={previewOptions}
    source={preview && canToggle && !preview.plain && preview.text ? editing || source : undefined}
    wrap={preview && (editing || source || !canToggle || preview.plain) ? wrap : undefined} />;
  if (error && !draft?.dirty) return <>{toolbar}{staged === undefined
    ? <ExternalPreview project={project} path={path} message={errorMessage(t, error)} />
    : message(errorMessage(t, error))}</>;
  if (data === undefined) return <>{toolbar}{message(t("loading"))}</>;

  function render(value: Data) {
    if ("patch" in value) return <SingleDiffPanel projectId={id} path={path} viewerRef={diff} scope={scope} {...value} staged={!!staged} />;
    if (value instanceof ArrayBuffer || (rendered && svg)) return <PreviewImageContent fallback={fallback} name={path}
      data={value instanceof ArrayBuffer ? value : value.text} checker={checker} actual={actual} toggleActual={toggleActual} setSize={setImageSize} />;
    if (editing && editable && draft) return <EditableSourceView ref={editor} draft={draft} page={page}
      wrap={wrap} finish={() => setEditing(false)} />;
    if (!value.text) return message(t("emptyFile"));
    if (value.plain) return <>
      <div className="notice">
        {t("plain")}
        {(offset > 0 || value.nextOffset !== null) && <>
          <button disabled={!offset} title={t("prev")} onClick={() => turn(null)}><ChevronLeft size={14} /></button>
          {position.pages.length}
          <button disabled={value.nextOffset === null} title={t("next")} onClick={() => turn(value.nextOffset)}><ChevronRight size={14} /></button>
        </>}
      </div>
      <div className="scroll-view"><pre className={wrap ? "plain wrap" : "plain"}>{value.text}</pre></div>
    </>;
    if (!source && json) return jsonData === undefined ? fallback : <JsonPreview data={jsonData} expandAll={expandAll} sortKeys={sortKeys} />;
    if (!source && table) return <DelimitedTablePreview text={value.text} delimiter={kind === "csv" ? "," : "\t"} findRef={tableFind} findCell={findCell} />;
    if (!source && kind === "mermaid") return <MermaidViewer key={value.text} text={value.text} allowed={safeDiagram(value.text)}
      zoom zoomLabels={zoomLabels} errorLabel={t("diagramError")} copySvgLabel={t("copySvg")} copiedLabel={t("completed")} />;
    if (!source && kind === "markdown") return <div className="scroll-view"><MarkdownPreview text={value.text} project={project} path={path} navigate={navigate} /></div>;
    return <PierrePool><ReadOnlySourcePreview viewerRef={viewer} wordWrap={wrap} name={path} text={value.text} /></PierrePool>;
  }
  const closePrompt = () => { setPrompt(undefined); tableFind.current?.("", false); };
  return <>{toolbar}<div ref={holder} className="reader-host">
    {prompt && <form className="reader-find" onSubmit={e => {
      e.preventDefault();
      if (!query || !("text" in data)) return;
      if (prompt === "goLine") {
        const lineNumber = Math.max(1, Math.min(Number(query), data.text.split("\n").length));
        if (editor.current) editor.current.goLine(lineNumber);
        else if (holder.current) goToLine(holder.current, viewer.current, lineNumber);
        setPrompt(undefined);
      } else {
        const previous = e.nativeEvent instanceof SubmitEvent && e.nativeEvent.submitter?.getAttribute("value") === "prev";
        if (tableFind.current) return tableFind.current(query, previous);
        const container = holder.current?.querySelector(".scroll-view");
        if (container) findText(container, query, previous);
      }
    }}>
      <input autoFocus aria-label={t(prompt)} type={prompt === "goLine" ? "number" : "text"} min="1" placeholder={t(prompt)}
        value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape") { e.preventDefault(); closePrompt(); }
          if (prompt === "find" && e.key === "Enter" && e.shiftKey) {
            e.preventDefault();
            e.currentTarget.form?.querySelector<HTMLButtonElement>("button[value=prev]")?.click();
          }
        }} />
      <button title={t("next")}><ChevronRight /></button>
      {prompt === "find" && <button value="prev" title={t("prev")}><ChevronLeft /></button>}
      <button type="button" title={t("close")} onClick={closePrompt}><X /></button>
    </form>}
    <PreviewBoundary key={editing ? "edit" : String(source)} text={"text" in data ? data.text : undefined} fallback={table && !source ? message(t("tableError")) : fallback}>
      <Suspense fallback={message(t("loading"))}>
        <Surface page={page} zoom={zoom} viewer={viewer} diff={diff} pendingFind={pendingFind}
          mode={editing ? "edit" : "text" in data ? data.plain ? "plain" : data.text ? source ? "source" : kind : "empty" : "viewer"}>
          {!!error && draft?.dirty && <div className="notice" role="status">{errorMessage(t, error)}</div>}
          {legacyEncoding && <div className="notice" role="status">{legacyEncoding} · {t("readOnlyEncoding")}</div>}
          {editable && draft?.conflict && <div className="notice" role="status">
            {t("diskChanged")}
            <button disabled={draft.saving} onClick={() => revertDraft(key)}>{t("reload")}</button>
            <button className="notice-primary" disabled={draft.saving} onClick={() => void saveDraft(key, draft.conflict?.revision)}>{t("overwrite")}</button>
          </div>}
          {draft?.saveError && <div className="notice" role="status">
            {saveErrorMessage(t, draft.saveError)}
            <button aria-label={t("dismiss")} onClick={() => dismissSaveError(key)}><X size={14} /></button>
          </div>}
          {render(data)}
        </Surface>
      </Suspense>
    </PreviewBoundary>
  </div></>;
}

function PreviewImageContent({ data, name, fallback, actual, checker, toggleActual, setSize }: {
  data: ArrayBuffer | string; name: string; fallback: ReactNode;
  actual: boolean; checker: boolean; toggleActual:() => void; setSize:(size?:string) => void;
}) {
  const [src, setSrc] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([data], { type: typeof data === "string" ? "image/svg+xml" : "" }));
    setSrc(url);
    setInvalid(false);
    return () => { URL.revokeObjectURL(url); setSize(); };
  }, [data, setSize]);
  if (invalid) return fallback;
  return <div className={"scroll-view flex" + (checker ? " is-checkerboard" : "")}>
    {src && <img src={src} alt={name}
      onLoad={({ currentTarget }) => setSize(`${currentTarget.naturalWidth} × ${currentTarget.naturalHeight}`)}
      onError={() => setInvalid(true)}
      className={actual ? "m-auto max-w-none cursor-zoom-out" : "m-auto max-h-full max-w-full cursor-zoom-in"}
      onClick={toggleActual} />}
  </div>;
}

function findText(root: Element, query: string, previous: boolean) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const selection = window.getSelection();
  if (!selection) return;
  const current = selection.rangeCount ? selection.getRangeAt(0) : undefined;
  const needle = query.toLowerCase();
  let first: Range | undefined, last: Range | undefined, before: Range | undefined, after: Range | undefined;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.nodeValue?.toLowerCase() ?? "";
    const start = current?.startContainer === node ? current.startOffset : -1;
    const pos = value.indexOf(needle);
    if (pos === -1) continue;
    const range = (i: number) => {
      const r = document.createRange();
      r.setStart(node!, i);
      r.setEnd(node!, i + needle.length);
      return r;
    };
    first ??= range(pos);
    if (start >= 0) {
      before = start > 0 && value.lastIndexOf(needle,start-1) >= 0 ? range(value.lastIndexOf(needle,start-1)) : last;
      const next = value.indexOf(needle,start + needle.length);
      after = next < 0 ? undefined : range(next);
    } else if (current && current.comparePoint(node,0) === 1) after ??= range(pos);
    last = range(value.lastIndexOf(needle));
  }
  const target = previous ? before ?? last : after ?? first;
  if (!target) return;
  selection.removeAllRanges();
  selection.addRange(target);
  root.scrollTop += target.getBoundingClientRect().top - root.getBoundingClientRect().top - root.clientHeight / 2;
}
