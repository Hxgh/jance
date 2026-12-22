import { filePreviewKind } from "../../../../../packages/shared/src/filePreview.ts";
import { filePreviewDelimiter } from "../../../../../packages/shared/src/delimitedPreview.ts";

// T3 identifies candidates. Jance decides which ones have a local reader.
// File names are literal: #, ? and % are not URL delimiters here.
export function previewKind(path: string) {
  const name = path.split(/[\\/]/).at(-1) ?? "";
  const kind = filePreviewKind({ name });
  switch (kind) {
    case "audio": case "video": case "pdf": case "docx": case "xlsx": case "pptx":
    case "markdown": case "mermaid":
      return kind;
    case "image":
      return /\.svg$/i.test(name) ? "svg" : "image";
    case "odt": case "ods": case "odp": case "epub": case "rtf":
    case "archive": case "sqlite": case "font":
      return "external";
    default: {
      if (/\.(doc|xls|ppt|pages|numbers|key)$/i.test(name)) return "external";
      if (/\.json$/i.test(name)) return "json";
      const delimiter = filePreviewDelimiter({ name });
      if (delimiter) return delimiter === "," ? "csv" : "tsv";
      // Unknown extensions may still be readable. Rust rejects binary data.
      return "text";
    }
  }
}

export type PreviewKind = ReturnType<typeof previewKind>;
export function isDocumentKind(kind: PreviewKind) {
  return kind === "docx" || kind === "pptx" || kind === "xlsx" || kind === "pdf";
}

export function hasSource(path: string) {
  const kind = previewKind(path);
  return kind === "text" || kind === "svg" || kind === "json" || kind === "markdown"
    || kind === "mermaid" || kind === "csv" || kind === "tsv";
}

// T3 MermaidViewer guard: reject external resources before layout, including YAML metadata.
export function safeDiagram(text: string) {
  return text.length <= 64 * 1024 && !/%%\s*\{|^\s*---|<\/?[A-Za-z]|<[!?]|@\s*\{|\b(?:img|image)\s*:|url\s*\(|@import|(?:https?|data|blob|file):/im.test(text);
}

export type TableMatch = { row: number; column: number; query: string };

// Scan actual cells, including unmounted rows and columns. Keep only the current hit.
export function findCell(rows: readonly (readonly string[])[], value: string, previous: boolean, current?: TableMatch) {
  const query = value.toLowerCase();
  if (!query || !rows.length) return;
  const start = current?.query === query ? current : undefined;
  const step = previous ? -1 : 1;
  let row = start?.row ?? (previous ? rows.length - 1 : 0);
  const limit = start ? rows.length + 1 : rows.length;
  for (let count = 0; count < limit; count++) {
    const cells = rows[row];
    const first = count === 0 && start ? start.column + step : previous ? cells.length - 1 : 0;
    for (let column = first; column >= 0 && column < cells.length; column += step) {
      if (cells[column].toLowerCase().includes(query)) return { row, column, query };
    }
    row = (row + step + rows.length) % rows.length;
  }
}
