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

export function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
}

/**
 * Resolve a Markdown relative href/src strictly inside the workspace root.
 * Rejects schemes (`http:`, `data:`, `file:`, etc.), protocol-relative URLs,
 * absolute paths, Windows drives, NUL bytes, and traversals escaping above root.
 */
export function resolveMarkdownPath(currentPath: string, raw: string | undefined): string | null {
  if (!raw) return null;
  const stripped = raw.trim().split(/[?#]/, 1)[0]?.trim() ?? "";
  if (!stripped || stripped.startsWith("/") || stripped.startsWith("\\") || stripped.includes("\0")) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(stripped)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(stripped);
  } catch {
    return null;
  }
  if (!decoded || decoded.startsWith("/") || decoded.startsWith("\\") || decoded.includes("\0")) return null;
  if (/^[a-zA-Z]:/.test(decoded)) return null;
  const dirParts = currentPath.replaceAll("\\", "/").split("/").slice(0, -1).filter(Boolean);
  const stack = [...dirParts];
  for (const seg of decoded.replaceAll("\\", "/").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (!stack.length) return null;
      stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return stack.length ? stack.join("/") : null;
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
