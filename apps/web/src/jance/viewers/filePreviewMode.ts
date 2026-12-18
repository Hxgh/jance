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
