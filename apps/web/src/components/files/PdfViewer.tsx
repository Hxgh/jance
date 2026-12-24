import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  AbortException,
  PasswordResponses,
  RenderingCancelledException,
  TextLayer,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type RenderTask,
} from "pdfjs-dist";
import { ChevronDown, ChevronUp, ListTree, Lock, Maximize2, Minus, Plus, RotateCw, Search, X } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Tooltip } from "~/components/ui/tooltip";
import { isElementOfAnyWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import { openPdf } from "./pdfDocument";
import {
  PDF_MAX_ZOOM,
  PDF_MIN_ZOOM,
  PDF_PAGE_GAP,
  currentPdfPage,
  parsePdfPageInput,
  pdfFindIncludes,
  pdfFindMatchRuns,
  pdfPageOffsets,
  pdfPageScrollTop,
  pdfPageText,
  pdfPageWidth,
  pdfResizedScrollTop,
  stepPdfZoom,
  visiblePdfPages,
  type PdfReadFn,
} from "./pdfLayout";
import "./pdfViewer.css";

const MAX_PAGES = 2000;
const MAX_FIND_TEXT = 4 * 1024 * 1024;
const LOAD_TIMEOUT_MS = 30_000;
const MAX_PREMEASURE_PAGES = 40;

export type PdfScrollPosition = { top: number };
export type PdfMessageKey = "name" | "prev" | "next" | "smaller" | "larger" | "find" | "loading" | "emptyFile" | "unsupported" | "read";

export type PdfViewerProps = {
  size: number;
  read: PdfReadFn;
  position: PdfScrollPosition;
  current: boolean;
  onError: () => void;
  t: (key: PdfMessageKey) => string;
  matchReaderShortcut: (event: globalThis.KeyboardEvent) => string | undefined;
};

type CachedView = {
  zoom: number | null;
  left: number;
};

const viewMemory = new WeakMap<PdfScrollPosition, CachedView>();

type PdfLink = { box: readonly [number, number, number, number] } & (
  | { url: string }
  | { page: number }
);

type PdfOutlineNode = {
  title: string;
  dest: unknown;
  items: readonly PdfOutlineNode[];
};

function PdfOutlineList({
  items,
  depth,
  onSelect,
}: {
  items: readonly PdfOutlineNode[];
  depth: number;
  onSelect: (dest: unknown) => void;
}) {
  return (
    <ul className="pdf-outline-list">
      {items.map((item, idx) => (
        <li key={`${depth}:${idx}:${item.title}`}>
          <button
            type="button"
            className="pdf-outline-item"
            style={{ paddingLeft: `${10 + depth * 12}px` }}
            title={item.title}
            onClick={() => onSelect(item.dest)}
          >
            <span>{item.title}</span>
          </button>
          {item.items.length > 0 && (
            <PdfOutlineList items={item.items} depth={depth + 1} onSelect={onSelect} />
          )}
        </li>
      ))}
    </ul>
  );
}

async function pdfLinkPage(pdf: PDFDocumentProxy, dest: unknown): Promise<number | null> {
  const explicit: unknown = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
  if (!Array.isArray(explicit)) return null;
  const [ref] = explicit as unknown[];
  if (Number.isInteger(ref)) return ref as number;
  if (typeof ref !== "object" || ref === null) return null;
  return pdf.getPageIndex(ref as Parameters<PDFDocumentProxy["getPageIndex"]>[0]);
}

function PdfPage(props: {
  document: PDFDocumentProxy;
  index: number;
  width: number;
  rotation: number;
  query: string;
  pageLabel: string;
  linkPageLabel: (page: number) => string;
  onSize: (index: number, ratio: number) => void;
  onError: () => void;
  onPageLink: (index: number) => void;
}) {
  const [links, setLinks] = useState<readonly PdfLink[]>([]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const painted = useRef<PDFDocumentProxy | null>(null);
  const onSizeRef = useRef(props.onSize);
  const onErrorRef = useRef(props.onError);
  onSizeRef.current = props.onSize;
  onErrorRef.current = props.onError;

  const { document: pdf, index, width, rotation, query, pageLabel, linkPageLabel, onPageLink } = props;

  useEffect(() => {
    const node = canvas.current;
    return () => {
      if (node) {
        node.width = 0;
        node.height = 0;
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let paint: RenderTask | undefined;
    let layer: TextLayer | undefined;
    let layerPromise: Promise<unknown> | undefined;
    let loadedPage: PDFPageProxy | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    void (async () => {
      // Delay re-rasterizing when dragging width/zoom so the painted canvas scales smoothly via CSS.
      if (painted.current === pdf) {
        await new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 150);
        });
      }
      if (cancelled) return;
      const page = await pdf.getPage(index + 1);
      loadedPage = page;
      if (cancelled || !canvas.current || !text.current) {
        page.cleanup();
        return;
      }
      const pageRotation = (page.rotate + rotation) % 360;
      const natural = page.getViewport({ scale: 1, rotation: pageRotation });
      onSizeRef.current(index, natural.height / natural.width);
      const viewport = page.getViewport({ scale: width / natural.width, rotation: pageRotation });
      const ratio = Math.min(
        2,
        window.devicePixelRatio || 1,
        Math.sqrt((8 * 1024 * 1024) / Math.max(1, viewport.width * viewport.height)),
      );

      // Paint into an offscreen buffer so resizing the visible canvas never flashes blank.
      const buffer = document.createElement("canvas");
      buffer.width = Math.max(1, Math.ceil(viewport.width * ratio));
      buffer.height = Math.max(1, Math.ceil(viewport.height * ratio));
      paint = page.render({
        canvas: buffer,
        viewport,
        transform: [ratio, 0, 0, ratio, 0, 0],
        background: "white",
      });

      text.current.replaceChildren();
      text.current.style.setProperty("--total-scale-factor", String(viewport.scale));
      layer = new TextLayer({
        container: text.current,
        viewport,
        textContentSource: page.streamTextContent(),
      });
      layerPromise = layer.render();

      const shown = paint.promise.then(() => {
        if (cancelled || !canvas.current) return;
        canvas.current.width = buffer.width;
        canvas.current.height = buffer.height;
        canvas.current.getContext("2d", { alpha: false })?.drawImage(buffer, 0, 0);
        buffer.width = 0;
        buffer.height = 0;
        painted.current = pdf;
      });

      const linked = page
        .getAnnotations({ intent: "display" })
        .then(async (annotations) => {
          const found: PdfLink[] = [];
          for (const annotation of annotations) {
            if (annotation.subtype !== "Link" || !Array.isArray(annotation.rect)) continue;
            const [x1, y1] = viewport.convertToViewportPoint(
              annotation.rect[0] as number,
              annotation.rect[1] as number,
            );
            const [x2, y2] = viewport.convertToViewportPoint(
              annotation.rect[2] as number,
              annotation.rect[3] as number,
            );
            const box = [
              Math.min(x1, x2) / viewport.width,
              Math.min(y1, y2) / viewport.height,
              Math.abs(x2 - x1) / viewport.width,
              Math.abs(y2 - y1) / viewport.height,
            ] as const;
            if (typeof annotation.url === "string" && /^https?:\/\//i.test(annotation.url)) {
              found.push({ box, url: annotation.url });
              continue;
            }
            const target = await pdfLinkPage(pdf, annotation.dest).catch(() => null);
            if (target !== null && target >= 0 && target < pdf.numPages) {
              found.push({ box, page: target });
            }
          }
          if (!cancelled) setLinks(found);
        })
        .catch(() => undefined);

      await Promise.all([shown, layerPromise, linked]);
    })().catch((cause: unknown) => {
      if (
        cancelled ||
        cause instanceof RenderingCancelledException ||
        cause instanceof AbortException
      ) {
        return;
      }
      onErrorRef.current();
    });

    return () => {
      cancelled = true;
      clearTimeout(timer);
      paint?.cancel();
      layer?.cancel();
      void Promise.allSettled([paint?.promise, layerPromise]).then(() => {
        loadedPage?.cleanup();
      });
    };
  }, [pdf, index, width, rotation]);

  useEffect(() => {
    const node = text.current;
    if (!node) return;
    if (!query.trim()) {
      for (const hit of node.querySelectorAll(".pdf-find-match")) {
        hit.classList.remove("pdf-find-match");
      }
      return;
    }
    const mark = () => {
      const elements = Array.from(node.querySelectorAll('span[role="presentation"], br'));
      const hits = pdfFindMatchRuns(
        elements.map((element) => (element.tagName === "BR" ? "\n" : (element.textContent ?? ""))),
        query,
      );
      elements.forEach((element, idx) => element.classList.toggle("pdf-find-match", Boolean(hits[idx])));
    };
    mark();
    const observer = new MutationObserver(mark);
    observer.observe(node, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [query]);

  return (
    <>
      <canvas ref={canvas} aria-label={pageLabel} className="pdf-canvas" />
      <div ref={text} data-pdf-text-layer />
      {links.length > 0 && (
        <div className="pdf-links">
          {links.map((link) => {
            const [left, top, boxWidth, boxHeight] = link.box;
            const key = `${link.box.join()}:${"url" in link ? link.url : link.page}`;
            const style: CSSProperties = {
              left: `${left * 100}%`,
              top: `${top * 100}%`,
              width: `${boxWidth * 100}%`,
              height: `${boxHeight * 100}%`,
            };
            return "url" in link ? (
              <a
                key={key}
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={link.url}
                style={style}
              />
            ) : (
              <a
                key={key}
                href={`#page=${link.page + 1}`}
                aria-label={linkPageLabel(link.page)}
                style={style}
                onClick={(event) => {
                  event.preventDefault();
                  onPageLink(link.page);
                }}
                onAuxClick={(event) => {
                  if (event.button === 1) event.preventDefault();
                }}
              />
            );
          })}
        </div>
      )}
    </>
  );
}

export default function PdfViewer({ size, read, position, current, onError, t, matchReaderShortcut }: PdfViewerProps) {
  const zh = t("name") === "简策";

  const tRef = useRef(t);
  tRef.current = t;
  const matchShortcutRef = useRef(matchReaderShortcut);
  matchShortcutRef.current = matchReaderShortcut;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const positionRef = useRef(position);
  positionRef.current = position;
  const currentRef = useRef(current);
  currentRef.current = current;
  const readRef = useRef(read);
  readRef.current = read;

  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [incorrectPassword, setIncorrectPassword] = useState<boolean | null>(null);
  const [passwordDraft, setPasswordDraft] = useState("");
  const submitPassword = useRef<((password: string) => void) | null>(null);
  const reportedErrorRef = useRef(false);

  const [ratios, setRatios] = useState<readonly number[]>([]);
  const [rotation, setRotation] = useState(0);
  const [outline, setOutline] = useState<readonly PdfOutlineNode[]>([]);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [zoom, setZoom] = useState<number | null>(() => viewMemory.get(position)?.zoom ?? null);
  const [pageWidth, setPageWidth] = useState(612);
  const [viewport, setViewport] = useState({ width: 600, height: 800 });
  const [scrolled, setScrolled] = useState<{
    top: number;
    width: number;
    pdf: PDFDocumentProxy | null;
  }>({ top: 0, width: 0, pdf: null });

  const [pageDraft, setPageDraft] = useState<string | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<number[]>([]);
  const [finding, setFinding] = useState(false);
  const [findError, setFindError] = useState<string | null>(null);
  const [match, setMatch] = useState(0);

  const scroll = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const findTextCache = useRef<{ pdf: PDFDocumentProxy; pages: string[] } | null>(null);
  const restoredForRef = useRef<{ pdf: PDFDocumentProxy; position: PdfScrollPosition } | null>(null);
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const rotationRef = useRef(rotation);
  rotationRef.current = rotation;

  const zoomAnchor = useRef<{
    page: number;
    offset: number;
    width: number;
    zoom: number | null;
    point: { clientX: number; clientY: number; time: number; x: number; y: number } | undefined;
  } | null>(null);
  const lastPinch = useRef<{
    clientX: number;
    clientY: number;
    x: number;
    y: number;
    page: number;
    width: number;
    time: number;
  } | null>(null);

  const reportFatal = useCallback((message: string) => {
    setError(message);
    if (!reportedErrorRef.current) {
      reportedErrorRef.current = true;
      onErrorRef.current();
    }
  }, []);

  const ready = pdf !== null && error === null;

  useLayoutEffect(() => {
    if (ready && findOpen) findInput.current?.focus({ preventScroll: true });
  }, [ready, findOpen]);

  const closeFind = useCallback(() => {
    scroll.current?.focus({ preventScroll: true });
    setFindOpen(false);
    setQuery("");
    setMatches([]);
    setFindError(null);
    setFinding(false);
  }, []);

  useEffect(() => {
    reportedErrorRef.current = false;
    restoredForRef.current = null;
    findTextCache.current = null;
    setPdf(null);
    setError(null);
    setIncorrectPassword(null);
    setPasswordDraft("");
    setRatios([]);
    setRotation(0);
    setOutline([]);
    setOutlineOpen(false);
    setPageDraft(null);
    setFindOpen(false);
    setQuery("");
    setMatches([]);
    setFindError(null);
    setFinding(false);
    setMatch(0);

    if (!Number.isFinite(size) || size <= 0) {
      reportFatal(size === 0 ? tRef.current("emptyFile") : tRef.current("unsupported"));
      return;
    }

    let disposed = false;
    let transportFailed = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let opened: ReturnType<typeof openPdf> | undefined;

    const armTimeout = () => {
      clearTimeout(timeout);
      timeout = setTimeout(() => {
        if (disposed) return;
        transportFailed = true;
        opened?.transport.abort();
        void opened?.task.destroy().catch(() => {});
        reportFatal(tRef.current("read"));
      }, LOAD_TIMEOUT_MS);
    };

    try {
      opened = openPdf({
        size,
        read: (offset, length) => readRef.current(offset, length),
        onTransportError: () => {
          if (disposed) return;
          transportFailed = true;
          clearTimeout(timeout);
          opened?.transport.abort();
          void opened?.task.destroy().catch(() => {});
          reportFatal(tRef.current("read"));
        },
      });
    } catch {
      reportFatal(tRef.current("unsupported"));
      return;
    }

    const { task, transport } = opened;
    armTimeout();

    task.onPassword = (updatePassword: (password: string) => void, reason: number) => {
      if (disposed) return;
      clearTimeout(timeout);
      submitPassword.current = (password) => {
        submitPassword.current = null;
        armTimeout();
        updatePassword(password);
      };
      setPasswordDraft("");
      setIncorrectPassword(reason === PasswordResponses.INCORRECT_PASSWORD);
    };

    void task.promise
      .then(async (document) => {
        if (disposed) return;
        if (document.numPages <= 0) {
          throw new Error("empty");
        }
        if (document.numPages > MAX_PAGES) {
          const isZh = tRef.current("name") === "简策";
          throw new Error(
            isZh
              ? "预览最多支持 2,000 页，请使用系统应用打开完整文件。"
              : "Preview limited to 2,000 pages. Open with system app to read in full.",
          );
        }
        const first = (await document.getPage(1)).getViewport({ scale: 1 });
        if (disposed) return;
        const firstRatio = first.height / first.width;
        const { width: estWidth } = pdfPageWidth(
          viewportRef.current.width,
          first.width,
          zoomRef.current,
        );
        const estStep = Math.max(1, estWidth * firstRatio + PDF_PAGE_GAP);
        const savedTop = Math.max(0, positionRef.current.top);
        const estPage =
          savedTop > 0 ? Math.min(document.numPages - 1, Math.floor(savedTop / estStep)) : 0;
        const premeasureCount =
          estPage > 0 && estPage < MAX_PREMEASURE_PAGES ? Math.min(document.numPages, estPage + 1) : 1;

        const extraSizes =
          premeasureCount > 1
            ? await Promise.all(
                Array.from({ length: premeasureCount - 1 }, async (_, idx) => {
                  const p = await document.getPage(idx + 2);
                  const v = p.getViewport({ scale: 1 });
                  return v.height / v.width;
                }),
              )
            : [];
        if (disposed) return;

        setPageWidth(first.width);
        setRatios(
          Array.from({ length: document.numPages }, (_, idx) =>
            idx === 0 ? firstRatio : (extraSizes[idx - 1] ?? firstRatio),
          ),
        );
        setPdf(document);
        void document.getOutline().then((items) => {
          if (!disposed && Array.isArray(items) && items.length > 0) {
            setOutline(items as readonly PdfOutlineNode[]);
          }
        }).catch(() => undefined);
      })
      .catch((cause: unknown) => {
        if (disposed || transportFailed) return;
        transport.abort();
        void task.destroy().catch(() => {});
        const msg = cause instanceof Error ? cause.message : "";
        if (msg.includes("2,000") || msg.includes("2000")) {
          reportFatal(msg);
        } else {
          reportFatal(tRef.current("unsupported"));
        }
      })
      .finally(() => {
        clearTimeout(timeout);
      });

    return () => {
      disposed = true;
      submitPassword.current = null;
      clearTimeout(timeout);
      transport.abort();
      void task.destroy().catch(() => {});
    };
  }, [size, position, reportFatal]);

  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const update = () => {
      setViewport({ width: node.clientWidth, height: node.clientHeight });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const { scale, width } = pdfPageWidth(viewport.width, pageWidth, zoom);
  const offsets = pdfPageOffsets(ratios, width);
  const resized = pdf !== null && scrolled.pdf === pdf && scrolled.width !== width;
  const scrollTop = resized ? pdfResizedScrollTop(ratios, scrolled, width) : scrolled.top;
  const currentPage = currentPdfPage(offsets, ratios.length, scrollTop);
  const visible = visiblePdfPages(ratios, offsets, scrollTop, viewport.height);

  const onSize = useCallback((index: number, ratio: number) => {
    setRatios((old) =>
      old[index] === ratio ? old : old.map((value, i) => (i === index ? ratio : value)),
    );
  }, []);

  const savePosition = useCallback(
    (node: HTMLDivElement, nextZoom: number | null) => {
      if (restoredForRef.current?.pdf !== pdf) return;
      positionRef.current.top = node.scrollTop;
      viewMemory.set(positionRef.current, {
        zoom: nextZoom,
        left: node.scrollLeft,
      });
    },
    [pdf],
  );

  // Restore saved position.top after the document's virtual page stage commits.
  useLayoutEffect(() => {
    const node = scroll.current;
    if (!pdf || !node) return;
    if (
      restoredForRef.current?.pdf === pdf &&
      restoredForRef.current?.position === position
    ) {
      return;
    }
    const nextZoom = viewMemory.get(position)?.zoom ?? null;
    if (zoom !== nextZoom) {
      setZoom(nextZoom);
      return;
    }
    const maxTop = Math.max(0, node.scrollHeight - node.clientHeight);
    const targetTop = Math.min(Math.max(0, position.top), maxTop);
    const savedLeft = viewMemory.get(position)?.left ?? 0;
    node.scrollTop = targetTop;
    node.scrollLeft = savedLeft;
    restoredForRef.current = { pdf, position };
    setScrolled({ top: node.scrollTop, width, pdf });
  }, [pdf, position, width, zoom]);

  const showPage = useCallback(
    (index: number) => {
      const node = scroll.current;
      if (!node || !pdf) return;
      const clamped = Math.max(0, Math.min(pdf.numPages - 1, index));
      node.scrollTop = pdfPageScrollTop(offsets, clamped);
    },
    [offsets, pdf],
  );

  const stepPage = (delta: -1 | 1) => {
    if (!pdf) return;
    const next = currentPage + delta;
    const atLimit = delta < 0 ? next <= 0 : next + 1 >= pdf.numPages;
    if (atLimit) scroll.current?.focus({ preventScroll: true });
    showPage(next);
  };

  const pageLeft = (pageWidthPx: number) => Math.max(PDF_PAGE_GAP, (viewport.width - pageWidthPx) / 2);

  const changeZoom = (value: number | null, client?: { x: number; y: number; time: number }) => {
    const node = scroll.current;
    const rect = client && node?.getBoundingClientRect();
    const top = (node?.scrollTop ?? 0) + (rect ? client.y - rect.top : 0);
    const last = lastPinch.current;
    const same =
      client &&
      last &&
      last.clientX === client.x &&
      last.clientY === client.y &&
      client.time - last.time < 500;
    const page = same ? last.page : rect ? currentPdfPage(offsets, ratios.length, top) : currentPage;
    zoomAnchor.current = {
      page,
      offset: top - (offsets[page]! - PDF_PAGE_GAP),
      width,
      zoom: value,
      point: rect && {
        clientX: client.x,
        clientY: client.y,
        time: client.time,
        x: same
          ? (last.x * width) / last.width
          : node!.scrollLeft + client.x - rect.left - pageLeft(width),
        y: same ? (last.y * width) / last.width : top - offsets[page]!,
      },
    };
    setZoom(value);
  };

  const zoomBy = (factor: number, clientX: number, clientY: number, time: number) => {
    const node = scroll.current;
    if (!pdf || !node) return;
    const pending = zoomAnchor.current;
    const from = pending?.zoom ?? scale;
    if (factor === 1 || (factor < 1 ? from <= PDF_MIN_ZOOM : from >= PDF_MAX_ZOOM)) return;
    const next = Math.min(PDF_MAX_ZOOM, Math.max(PDF_MIN_ZOOM, from * factor));
    if (next === from) return;
    if (pending) {
      pending.zoom = next;
      setZoom(next);
      return;
    }
    changeZoom(next, { x: clientX, y: clientY, time });
  };

  const gestureScale = useRef(1);
  const wheelHandlerRef = useRef<(event: WheelEvent) => void>(() => {});
  const gestureHandlerRef = useRef<(event: Event) => void>(() => {});

  wheelHandlerRef.current = (event: WheelEvent) => {
    if (!event.ctrlKey || !pdf) return;
    event.preventDefault();
    const delta = Math.max(-25, Math.min(25, event.deltaY));
    zoomBy(Math.exp(-delta / 100), event.clientX, event.clientY, event.timeStamp);
  };

  gestureHandlerRef.current = (event: Event) => {
    if (!pdf) return;
    event.preventDefault();
    if (event.type === "gestureend") return;
    const gesture = event as Event & { scale?: number; clientX?: number; clientY?: number };
    const next = gesture.scale;
    if (typeof next !== "number" || !Number.isFinite(next) || next <= 0) return;
    if (event.type === "gesturestart") {
      gestureScale.current = next;
      return;
    }
    const factor = next / gestureScale.current;
    gestureScale.current = next;
    zoomBy(factor, gesture.clientX ?? 0, gesture.clientY ?? 0, event.timeStamp);
  };

  useEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => wheelHandlerRef.current(event);
    const onGesture = (event: Event) => gestureHandlerRef.current(event);
    node.addEventListener("wheel", onWheel, { passive: false });
    node.addEventListener("gesturestart", onGesture, { passive: false });
    node.addEventListener("gesturechange", onGesture, { passive: false });
    node.addEventListener("gestureend", onGesture, { passive: false });
    return () => {
      node.removeEventListener("wheel", onWheel);
      node.removeEventListener("gesturestart", onGesture);
      node.removeEventListener("gesturechange", onGesture);
      node.removeEventListener("gestureend", onGesture);
    };
  }, []);

  const stepZoom = (direction: -1 | 1) => {
    const next = stepPdfZoom(scale, direction);
    const atLimit = direction < 0 ? next <= PDF_MIN_ZOOM : next >= PDF_MAX_ZOOM;
    if (atLimit) scroll.current?.focus({ preventScroll: true });
    changeZoom(next);
  };

  const fitPage = () => {
    const node = scroll.current;
    const ratio = ratios[currentPage];
    if (!node || !ratio) return;
    // The virtual layout normalizes every page to the same width.
    const fit = Math.min(
      (viewport.width - 2 * PDF_PAGE_GAP) / pageWidth,
      (viewport.height - 2 * PDF_PAGE_GAP) / (pageWidth * ratio),
    );
    const next = Math.min(PDF_MAX_ZOOM, Math.max(PDF_MIN_ZOOM, fit));
    // Anchor zoom at the page top, including when the scale is already correct.
    showPage(currentPage);
    node.scrollLeft = 0;
    if (next !== zoom) changeZoom(next);
  };

  useLayoutEffect(() => {
    const anchor = zoomAnchor.current;
    zoomAnchor.current = null;
    const node = scroll.current;
    if (!node || !pdf) return;
    if (anchor && anchor.width !== width) {
      const point = anchor.point;
      const ratio = width / anchor.width;
      lastPinch.current = point ? { ...point, page: anchor.page, width: anchor.width } : null;
      const rect = node.getBoundingClientRect();
      if (point) {
        node.scrollTop = offsets[anchor.page]! + point.y * ratio - (point.clientY - rect.top);
        node.scrollLeft = pageLeft(width) + point.x * ratio - (point.clientX - rect.left);
      } else {
        node.scrollTop = offsets[anchor.page]! - PDF_PAGE_GAP + anchor.offset * ratio;
      }
      setScrolled({ top: node.scrollTop, width, pdf });
      savePosition(node, zoom);
    } else if (resized) {
      node.scrollTop = scrollTop;
      setScrolled({ top: node.scrollTop, width, pdf });
      savePosition(node, zoom);
    } else if (anchor) {
      savePosition(node, zoom);
    }
  });

  const openOrFocusFind = useCallback(() => {
    if (!ready) return;
    if (findOpen) {
      findInput.current?.focus({ preventScroll: true });
      findInput.current?.select();
    } else {
      setFindOpen(true);
    }
  }, [ready, findOpen]);

  const keyCommandRef = useRef({
    openOrFocusFind,
    zoomIn: () => stepZoom(1),
    zoomOut: () => stepZoom(-1),
    resetZoom: () => {
      changeZoom(null);
      if (scroll.current) scroll.current.scrollLeft = 0;
    },
  });
  keyCommandRef.current = {
    openOrFocusFind,
    zoomIn: () => stepZoom(1),
    zoomOut: () => stepZoom(-1),
    resetZoom: () => {
      changeZoom(null);
      if (scroll.current) scroll.current.scrollLeft = 0;
    },
  };

  useEffect(() => {
    const onCommand = (event: Event) => {
      if (!currentRef.current) return;
      switch ((event as CustomEvent<string>).detail) {
        case "find": keyCommandRef.current.openOrFocusFind(); break;
        case "larger": keyCommandRef.current.zoomIn(); break;
        case "smaller": keyCommandRef.current.zoomOut(); break;
        case "reset": keyCommandRef.current.resetZoom(); break;
      }
    };
    const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!currentRef.current || !ready) return;
      const action = matchShortcutRef.current(event);
      if (action === "find") {
        event.preventDefault();
        keyCommandRef.current.openOrFocusFind();
      } else if (action === "larger") {
        event.preventDefault();
        keyCommandRef.current.zoomIn();
      } else if (action === "smaller") {
        event.preventDefault();
        keyCommandRef.current.zoomOut();
      } else if (action === "reset") {
        event.preventDefault();
        keyCommandRef.current.resetZoom();
      }
    };
    window.addEventListener("reader-command", onCommand);
    window.addEventListener("keydown", onWindowKeyDown);
    return () => {
      window.removeEventListener("reader-command", onCommand);
      window.removeEventListener("keydown", onWindowKeyDown);
    };
  }, [ready]);

  const firstMatch = matches[0];
  const jumpToPageRef = useRef((index: number) => {
    showPage(index);
  });
  jumpToPageRef.current = showPage;

  useLayoutEffect(() => {
    if (firstMatch !== undefined) jumpToPageRef.current(firstMatch);
  }, [firstMatch]);

  useEffect(() => {
    if (!pdf || !query.trim()) {
      setFinding(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setFinding(true);
      setFindError(null);
      setMatches([]);
      setMatch(0);
      void (async () => {
        if (findTextCache.current?.pdf !== pdf) findTextCache.current = { pdf, pages: [] };
        const { pages } = findTextCache.current;
        const found: number[] = [];
        const sizes: number[] = [];
        let totalChars = 0;

        for (let index = 0; index < pdf.numPages; index++) {
          const page = await pdf.getPage(index + 1);
          const pageSize = page.getViewport({ scale: 1, rotation: (page.rotate + rotationRef.current) % 360 });
          sizes.push(pageSize.height / pageSize.width);
          if (cancelled) return;
          const text = pages[index] ?? pdfPageText((await page.getTextContent()).items);
          if (cancelled) return;
          totalChars += text.length;
          if (totalChars > MAX_FIND_TEXT) {
            const isZh = tRef.current("name") === "简策";
            throw new Error(
              isZh
                ? "此 PDF 文本过多，无法在预览中查找。"
                : "This PDF has too much text to search in preview.",
            );
          }
          pages[index] = text;
          if (!pdfFindIncludes(text, query)) continue;
          found.push(index);
          if (found.length === 1) {
            setRatios((old) => [...sizes, ...old.slice(sizes.length)]);
            setMatches([index]);
          }
        }
        if (cancelled) return;
        setRatios(sizes);
        setMatches(found);
      })()
        .catch((cause: unknown) => {
          if (cancelled) return;
          const isZh = tRef.current("name") === "简策";
          const fallback = isZh ? "无法搜索此 PDF。" : "Could not search this PDF.";
          setFindError(cause instanceof Error && cause.message ? cause.message : fallback);
        })
        .finally(() => {
          if (!cancelled) setFinding(false);
        });
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pdf, query]);

  const stepMatch = (delta: -1 | 1) => {
    if (!matches.length) return;
    const next = (match + delta + matches.length) % matches.length;
    setMatch(next);
    showPage(matches[next]!);
  };

  const rotateClockwise = () => {
    if (!pdf) return;
    const nextRotation = (rotation + 90) % 360;
    setRotation(nextRotation);
    setRatios((old) => old.map((ratio) => (ratio > 0 ? 1 / ratio : ratio)));
    void pdf.getPage(1).then((firstPage) => {
      const vp = firstPage.getViewport({ scale: 1, rotation: (firstPage.rotate + nextRotation) % 360 });
      setPageWidth(vp.width);
    }).catch(() => undefined);
  };

  const jumpToOutline = (dest: unknown) => {
    if (!pdf || !dest) return;
    void pdfLinkPage(pdf, dest).then((target) => {
      if (target !== null && target >= 0 && target < pdf.numPages) {
        showPage(target);
      }
    }).catch(() => undefined);
  };

  const commitPageDraft = (raw: string) => {
    if (!pdf) return;
    const target = parsePdfPageInput(raw, pdf.numPages);
    setPageDraft(null);
    if (target !== null) showPage(target);
  };

  const selectAllContent = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (
      !ready ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    ) {
      return;
    }
    if (isElementOfAnyWindow(event.target) && event.target.closest("input, textarea")) return;
    const mac = /Mac/.test(navigator.platform);
    const isSelectAll =
      event.key.toLowerCase() === "a" &&
      (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
      !event.shiftKey &&
      !event.altKey;
    if (!isSelectAll) return;
    event.preventDefault();
    if (!pagesRef.current) return;
    pagesRef.current.ownerDocument.getSelection()?.selectAllChildren(pagesRef.current);
  };

  const pageLabel = (index: number) => (zh ? `第 ${index + 1} 页` : `Page ${index + 1}`);
  const goPageLabel = zh ? "跳转到页" : "Go to page";
  const fitWidthLabel = zh ? "适合宽度" : "Fit width";
  const fitPageLabel = zh ? "适合整页" : "Fit page";
  const resetToFitLabel = zoom === null ? (zh ? "实际大小 (100%)" : "Actual size (100%)") : fitWidthLabel;
  const findLabel = zh ? "在 PDF 中查找" : "Find in PDF";
  const closeFindLabel = zh ? "关闭" : "Close";
  const prevMatchLabel = zh ? "上一个匹配" : "Previous match";
  const nextMatchLabel = zh ? "下一个匹配" : "Next match";
  const searchingLabel = zh ? "正在查找…" : "Searching…";
  const outlineLabel = zh ? "文档目录" : "Outline";
  const rotateLabel = zh ? "顺时针旋转 90°" : "Rotate 90°";

  return (
    <div
      className="pdf-viewer"
      onKeyDown={(event) => {
        if (
          !ready ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229
        ) {
          return;
        }
        if (findOpen && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closeFind();
        } else if (outlineOpen && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setOutlineOpen(false);
        }
      }}
    >
      {ready && (
        <div className="pdf-toolbar">
          {outline.length > 0 && (
            <>
              <Tooltip label={outlineLabel}>
                <Button
                  size="icon-xs"
                  variant={outlineOpen ? "secondary" : "ghost-muted"}
                  aria-label={outlineLabel}
                  aria-pressed={outlineOpen}
                  onClick={() => setOutlineOpen((open) => !open)}
                >
                  <ListTree />
                </Button>
              </Tooltip>
              <span className="pdf-toolbar-sep" aria-hidden="true" />
            </>
          )}
          <div className="pdf-page-status">
            <input
              type="text"
              inputMode="numeric"
              aria-label={goPageLabel}
              title={goPageLabel}
              className="pdf-page-input"
              style={{ width: `${Math.max(2, String(pdf.numPages).length) + 1.2}ch` }}
              value={pageDraft ?? String(currentPage + 1)}
              onFocus={(event) => {
                setPageDraft(String(currentPage + 1));
                event.currentTarget.select();
              }}
              onChange={(event) => setPageDraft(event.target.value)}
              onBlur={(event) => {
                if (pageDraft !== null) commitPageDraft(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitPageDraft(event.currentTarget.value);
                  event.currentTarget.blur();
                  scroll.current?.focus({ preventScroll: true });
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setPageDraft(null);
                  event.currentTarget.blur();
                  scroll.current?.focus({ preventScroll: true });
                }
              }}
            />
            <span>/ {pdf.numPages}</span>
          </div>
          <Tooltip label={t("prev")}>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={t("prev")}
              disabled={currentPage === 0}
              onClick={() => stepPage(-1)}
            >
              <ChevronUp />
            </Button>
          </Tooltip>
          <Tooltip label={t("next")}>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={t("next")}
              disabled={currentPage + 1 >= pdf.numPages}
              onClick={() => stepPage(1)}
            >
              <ChevronDown />
            </Button>
          </Tooltip>
          <span className="pdf-toolbar-sep" aria-hidden="true" />
          <Tooltip label={t("smaller")}>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={t("smaller")}
              disabled={scale <= PDF_MIN_ZOOM}
              onClick={() => stepZoom(-1)}
            >
              <Minus />
            </Button>
          </Tooltip>
          <Tooltip label={resetToFitLabel}>
            <Button
              size="xs"
              variant="ghost"
              className="pdf-zoom-reset"
              aria-label={resetToFitLabel}
              onClick={() => {
                if (zoom === null) {
                  changeZoom(1);
                } else {
                  changeZoom(null);
                  if (scroll.current) scroll.current.scrollLeft = 0;
                }
              }}
            >
              {zoom === null ? fitWidthLabel : `${Math.round(scale * 100)}%`}
            </Button>
          </Tooltip>
          <Tooltip label={t("larger")}>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={t("larger")}
              disabled={scale >= PDF_MAX_ZOOM}
              onClick={() => stepZoom(1)}
            >
              <Plus />
            </Button>
          </Tooltip>
          <Tooltip label={fitPageLabel}>
            <Button size="icon-xs" variant="ghost-muted" aria-label={fitPageLabel} onClick={fitPage}>
              <Maximize2 />
            </Button>
          </Tooltip>
          <span className="pdf-toolbar-sep" aria-hidden="true" />
          <Tooltip label={rotateLabel}>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={rotateLabel}
              onClick={rotateClockwise}
            >
              <RotateCw />
            </Button>
          </Tooltip>
          <Tooltip label={t("find")}>
            <Button
              size="icon-xs"
              variant={findOpen ? "secondary" : "ghost-muted"}
              aria-label={t("find")}
              aria-pressed={findOpen}
              onClick={() => (findOpen ? closeFind() : openOrFocusFind())}
            >
              <Search />
            </Button>
          </Tooltip>
        </div>
      )}

      <div className="pdf-stage">
        {ready && outlineOpen && outline.length > 0 && (
          <aside className="pdf-outline" aria-label={outlineLabel}>
            <div className="pdf-outline-header">
              <span>{outlineLabel}</span>
              <button
                type="button"
                aria-label={closeFindLabel}
                title={closeFindLabel}
                onClick={() => setOutlineOpen(false)}
              >
                <X />
              </button>
            </div>
            <div className="pdf-outline-scroll scroll-view">
              <PdfOutlineList items={outline} depth={0} onSelect={jumpToOutline} />
            </div>
          </aside>
        )}
        {ready && findOpen && (
          <div className="pdf-find-wrap">
            <div className="reader-find pdf-find" role="search" aria-label={findLabel}>
              <input
                ref={findInput}
                type="text"
                role="searchbox"
                aria-label={findLabel}
                placeholder={findLabel}
                spellCheck={false}
                autoComplete="off"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setMatches([]);
                  setFindError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    closeFind();
                    return;
                  }
                  if (
                    event.key !== "Enter" ||
                    event.nativeEvent.isComposing ||
                    event.keyCode === 229
                  ) {
                    return;
                  }
                  event.preventDefault();
                  event.stopPropagation();
                  stepMatch(event.shiftKey ? -1 : 1);
                }}
              />
              {query && !findError && (
                <span role="status">
                  {finding
                    ? searchingLabel
                    : `${matches.length ? match + 1 : 0}/${matches.length}`}
                </span>
              )}
              {query && (
                <>
                  <button
                    type="button"
                    aria-label={prevMatchLabel}
                    title={prevMatchLabel}
                    disabled={!matches.length}
                    onClick={() => stepMatch(-1)}
                  >
                    <ChevronUp />
                  </button>
                  <button
                    type="button"
                    aria-label={nextMatchLabel}
                    title={nextMatchLabel}
                    disabled={!matches.length}
                    onClick={() => stepMatch(1)}
                  >
                    <ChevronDown />
                  </button>
                </>
              )}
              <button
                type="button"
                aria-label={closeFindLabel}
                title={closeFindLabel}
                onClick={closeFind}
              >
                <X />
              </button>
            </div>
            {findError && (
              <p role="status" className="pdf-find-error">
                {findError}
              </p>
            )}
          </div>
        )}

        <div
          ref={scroll}
          role="region"
          aria-label={zh ? "PDF 阅读器" : "PDF viewer"}
          tabIndex={0}
          className={cn("pdf-scroll scroll-view", !ready && "is-empty")}
          onScroll={(event) => {
            setScrolled({ top: event.currentTarget.scrollTop, width, pdf });
            savePosition(event.currentTarget, zoom);
          }}
          onKeyDown={selectAllContent}
        >
          {error ? (
            <div className="message">{error}</div>
          ) : incorrectPassword !== null ? (
            <div className="pdf-password">
              <Lock className="pdf-password-icon" aria-hidden="true" />
              <p className={cn("pdf-password-label", incorrectPassword && "pdf-password-error")}>
                {incorrectPassword
                  ? zh
                    ? "密码不正确，请重试"
                    : "Incorrect password, try again"
                  : zh
                    ? "此 PDF 已加密，请输入密码"
                    : "This PDF is password protected"}
              </p>
              <form
                className="pdf-password-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  const value = passwordDraft;
                  setIncorrectPassword(null);
                  setPasswordDraft("");
                  submitPassword.current?.(value);
                }}
              >
                <input
                  autoFocus
                  type="password"
                  className="pdf-password-input"
                  placeholder={zh ? "输入密码" : "Enter password"}
                  aria-label={zh ? "输入密码" : "Enter password"}
                  value={passwordDraft}
                  onChange={(event) => setPasswordDraft(event.target.value)}
                />
                <Button type="submit" size="sm">
                  {zh ? "打开" : "Unlock"}
                </Button>
              </form>
            </div>
          ) : !pdf ? (
            <div className="message">{t("loading")}</div>
          ) : (
            <div
              ref={pagesRef}
              className="pdf-pages"
              style={{
                height: `max(${offsets.at(-1) ?? 0}px, calc(100% + ${(offsets.at(-2) ?? PDF_PAGE_GAP) - PDF_PAGE_GAP}px))`,
                minWidth: width + 2 * PDF_PAGE_GAP,
              }}
            >
              {visible.map(({ index, ratio }) => (
                <div
                  key={index}
                  className="pdf-page"
                  style={
                    {
                      top: offsets[index],
                      left: pageLeft(width),
                      width,
                      height: width * ratio,
                      "--total-scale-factor": 1,
                    } as CSSProperties
                  }
                >
                  <PdfPage
                    document={pdf}
                    index={index}
                    width={width}
                    rotation={rotation}
                    query={query}
                    pageLabel={pageLabel(index)}
                    linkPageLabel={pageLabel}
                    onSize={onSize}
                    onError={() => reportFatal(tRef.current("unsupported"))}
                    onPageLink={showPage}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
