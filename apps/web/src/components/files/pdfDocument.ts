import {
  getDocument,
  GlobalWorkerOptions,
  PDFDataRangeTransport,
  PDFWorker,
  type PDFDocumentLoadingTask,
} from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  PDF_MAX_READ_SIZE,
  PDF_RANGE_BLOCK_SIZE,
  readBoundedRange,
  type PdfReadFn,
} from "./pdfLayout";

// Without a shared worker, pdf.js starts and compiles its worker script for every document.
let sharedWorker: PDFWorker | undefined;

function ensureWorker(): PDFWorker {
  GlobalWorkerOptions.workerSrc = workerUrl;
  if (sharedWorker && !sharedWorker.destroyed) return sharedWorker;
  if (typeof Worker !== "undefined") {
    try {
      // Load the same-origin module worker directly so custom schemes (e.g. tauri://) avoid blob wrappers.
      const port = new Worker(workerUrl, { type: "module" });
      const instance = PDFWorker.create({ port });
      port.addEventListener(
        "error",
        () => {
          if (sharedWorker === instance) sharedWorker = undefined;
        },
        { once: true },
      );
      sharedWorker = instance;
      return instance;
    } catch {
      // Fall back to PDFWorker's built-in loader / fake-worker path.
    }
  }
  const instance = new PDFWorker();
  sharedWorker = instance;
  return instance;
}

function pdfjsAssetUrl(subdir: "cmaps" | "standard_fonts" | "wasm"): string {
  const base = new URL(import.meta.env.BASE_URL || "/", window.location.href);
  return new URL(`pdfjs/${subdir}/`, base).href;
}

export class TrustedRangeTransport extends PDFDataRangeTransport {
  private readonly controller = new AbortController();
  private readonly read: PdfReadFn;
  private readonly maxReadBytes: number;
  private readonly onTransportError: (error: unknown) => void;
  private errored = false;

  constructor(options: {
    size: number;
    read: PdfReadFn;
    maxReadBytes?: number;
    onError: (error: unknown) => void;
  }) {
    super(options.size, null, false);
    this.read = options.read;
    this.maxReadBytes = options.maxReadBytes ?? PDF_MAX_READ_SIZE;
    this.onTransportError = options.onError;
  }

  override requestDataRange(begin: number, end: number): void {
    const start = Math.max(0, begin);
    const stop = Math.min(this.length, end);
    if (this.controller.signal.aborted || stop <= start) return;

    void readBoundedRange(this.read, start, stop, {
      maxChunkBytes: this.maxReadBytes,
      signal: this.controller.signal,
    }).then(
      (chunk) => {
        if (this.controller.signal.aborted) return;
        try {
          this.onDataRange(begin, chunk);
        } catch (cause) {
          if (!this.controller.signal.aborted && !this.errored) {
            this.errored = true;
            this.onTransportError(cause);
          }
        }
      },
      (cause: unknown) => {
        if (this.controller.signal.aborted || this.errored) return;
        this.errored = true;
        this.onTransportError(cause);
      },
    );
  }

  override abort(): void {
    this.controller.abort();
  }
}

export function openPdf(options: {
  size: number;
  read: PdfReadFn;
  onTransportError: (error: unknown) => void;
}): { task: PDFDocumentLoadingTask; transport: TrustedRangeTransport } {
  const transport = new TrustedRangeTransport({
    size: options.size,
    read: options.read,
    onError: options.onTransportError,
  });
  const task = getDocument({
    worker: ensureWorker(),
    range: transport,
    rangeChunkSize: PDF_RANGE_BLOCK_SIZE,
    disableRange: false,
    disableStream: true,
    disableAutoFetch: true,
    cMapUrl: pdfjsAssetUrl("cmaps"),
    cMapPacked: true,
    standardFontDataUrl: pdfjsAssetUrl("standard_fonts"),
    wasmUrl: pdfjsAssetUrl("wasm"),
    useSystemFonts: true,
    useWasm: true,
    canvasMaxAreaInBytes: 32 * 1024 * 1024,
  });
  return { task, transport };
}