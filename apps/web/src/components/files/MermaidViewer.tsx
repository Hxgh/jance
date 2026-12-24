import { ContextMenu } from "@base-ui/react/context-menu";
import DOMPurify from "dompurify";
import type { DiagramType } from "pele/lazy";
import { use, useCallback, useEffect, useRef, useState } from "react";

// Adapted from T3 Code's MermaidDiagram: share the loader across panes.
type Pele = typeof import("pele/lazy");
type PeleLoad = { readonly status: "loaded"; readonly pele: Pele } | { readonly status: "failed" };

let coreLoad: Promise<PeleLoad> | null = null;
// Each diagram type is its own chunk, so a file with one flowchart loads only
// the flowchart parser and layout.
const diagramLoads = new Map<DiagramType, Promise<PeleLoad>>();

function loadCore(): Promise<PeleLoad> {
  coreLoad ??= import("pele/lazy").then(
    (pele): PeleLoad => ({ status: "loaded", pele }),
    (): PeleLoad => ({ status: "failed" }),
  );
  return coreLoad;
}

function loadDiagramType(pele: Pele, type: DiagramType): Promise<PeleLoad> {
  let load = diagramLoads.get(type);
  if (!load) {
    load = pele.load(type).then(
      (): PeleLoad => ({ status: "loaded", pele }),
      (): PeleLoad => ({ status: "failed" }),
    );
    diagramLoads.set(type, load);
  }
  return load;
}

function detectDiagramType(pele: Pele, source: string): DiagramType | null {
  try {
    return pele.detectType(source);
  } catch {
    return null;
  }
}

let purifier: ReturnType<typeof DOMPurify> | null = null;

// Diagrams can come from untrusted documents. Pele escapes labels and
// links and images are off, so this is defense in depth against anything that
// could navigate, run script, or fetch remote content.
function sanitizeDiagramSvg(svg: string): Node {
  purifier ??= DOMPurify(window);
  const fragment = purifier.sanitize(svg, {
    FORBID_ATTR: ["href", "xlink:href", "src", "srcset"],
    FORBID_TAGS: ["a", "image", "foreignObject", "style"],
    USE_PROFILES: { svg: true, svgFilters: true },
    RETURN_DOM_FRAGMENT: true,
  });
  if (!fragment) throw new Error("Invalid SVG");
  return fragment;
}

export type MermaidZoomLabels = {
  readonly zoomIn: string;
  readonly zoomOut: string;
  readonly reset: string;
};

export default function MermaidViewer({
  text,
  allowed = true,
  errorLabel,
  zoom = true,
  zoomLabels,
  copySvgLabel,
  copiedLabel,
  embedded = false,
}: {
  text: string;
  allowed?: boolean;
  errorLabel: string;
  zoom?: boolean;
  zoomLabels?: MermaidZoomLabels;
  copySvgLabel?: string;
  copiedLabel?: string;
  embedded?: boolean;
}) {
  const [failed, fail] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1250);
    return () => clearTimeout(timer);
  }, [copied]);
  const source = text.trim();
  const core = allowed ? use(loadCore()) : null;
  const type = core?.status === "loaded" ? detectDiagramType(core.pele, source) : null;
  const load = core?.status === "loaded" && type ? use(loadDiagramType(core.pele, type)) : null;
  const zoomIn = zoomLabels?.zoomIn;
  const zoomOut = zoomLabels?.zoomOut;
  const reset = zoomLabels?.reset;
  const mount = useCallback((container: HTMLDivElement | null) => {
    if (!container || load?.status !== "loaded") return;
    try {
      const diagram = load.pele.mount(container, source, {
        links: false,
        images: false,
        zoom: zoom
          ? {
              always: !embedded,
              controls: true,
              labels: zoomIn && zoomOut && reset ? { zoomIn, zoomOut, reset } : undefined,
            }
          : false,
        autoDirection: false,
        sanitize: sanitizeDiagramSvg,
        onError: () => fail(true),
      });
      containerRef.current = container;
      return () => {
        containerRef.current = null;
        diagram.destroy();
      };
    } catch { fail(true); }
  }, [load, source, zoom, embedded, zoomIn, zoomOut, reset]);
  if (failed || load?.status !== "loaded") {
    return <div role="alert" className={embedded ? "markdown-mermaid-error" : "message"}>{errorLabel}</div>;
  }
  const copySvg = async () => {
    // Pele appends SVG icons inside the zoom controls alongside the sanitized diagram.
    const svg = containerRef.current?.querySelector(":scope > svg");
    if (!svg) return;
    try {
      await navigator.clipboard.writeText(svg.outerHTML);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return <ContextMenu.Root disabled={!copySvgLabel}>
    <ContextMenu.Trigger data-allow-contextmenu={copySvgLabel ? "" : undefined}
      className={embedded ? "mermaid-view is-embedded" : "mermaid-view mermaid-stage"}>
      {embedded ? <div className="flex w-full justify-center" ref={mount} /> :
        <div className="scroll-view">
          <div className="flex min-h-full w-full items-start justify-center" ref={mount} />
        </div>}
      {copied && copiedLabel && (
        <span role="status" className="pointer-events-none absolute bottom-2 right-2 rounded bg-popover px-2 py-1 text-xs text-popover-foreground">
          {copiedLabel}
        </span>
      )}
    </ContextMenu.Trigger>
    <ContextMenu.Portal>
      <ContextMenu.Positioner className="z-[150]" collisionPadding={6}>
        <ContextMenu.Popup className="context-menu tab-menu" finalFocus={false}>
          <ContextMenu.Item render={<button />} onClick={copySvg}>{copySvgLabel}</ContextMenu.Item>
        </ContextMenu.Popup>
      </ContextMenu.Positioner>
    </ContextMenu.Portal>
  </ContextMenu.Root>;
}
