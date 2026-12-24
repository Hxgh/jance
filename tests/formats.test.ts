import test from "node:test";
import assert from "node:assert/strict";
import { hasSource, previewKind } from "../apps/web/src/jance/core/fileKind.ts";
import { findCell, resolveMarkdownPath, safeDiagram, slugifyHeading } from "../apps/web/src/jance/viewers/filePreviewMode.ts";
import { filePreviewKind } from "../packages/shared/src/filePreview.ts";
import { parseDelimitedPreview } from "../packages/shared/src/delimitedPreview.ts";

test("T3 file detection respects literal desktop names and ambiguous MIME types", () => {
  assert.equal(filePreviewKind({ name: "index.ts", mimeType: "video/mp2t" }), "text");
  for (const [name, kind] of Object.entries({
    "clip.mp4/entry.ts": "text", "go.mod": "text", "C:\\notes\\稿#1.MDX": "markdown",
    "100% #1.MP4": "video", "name.mp4#part": "text", "a.m2ts": "video",
    "demo.MP3": "audio", "music.WAV": "audio", "图.HEIC": "image",
    "diagram.SVG": "svg", "data.Json": "json", "text.unknown": "text",
    "demo.MMD": "mermaid", "文件.mermaid": "mermaid", "#2.CsV": "csv", "3.TSV": "tsv",
    "data.rtf": "external", "old.xls": "external", "book.epub": "external",
  })) assert.equal(previewKind(name), kind, name);
});

test("source actions stay available for text views only", () => {
  for (const ext of ["md", "js", "json", "csv", "tsv", "mmd", "svg", "html"]) {
    assert.ok(hasSource("sample." + ext), ext);
  }
  for (const ext of ["mp4", "pdf", "mp3", "wav", "pptx", "jpg", "doc", "zip", "sqlite", "woff"]) {
    assert.ok(!hasSource("sample." + ext), ext);
  }
});

test("table parsing preserves escaped quotes, embedded newlines and empty cells", () => {
  assert.deepEqual(parseDelimitedPreview('\uFEFF标题,内容\r\n"甲,乙","一\n""二"""\r\n', ","), {
    rows: [["标题", "内容"], ["甲,乙", '一\n"二"']], truncated: false,
  });
  assert.deepEqual(parseDelimitedPreview("a;b;c\n1;2;", ",").rows, [["a", "b", "c"], ["1", "2", ""]]);
  assert.deepEqual(parseDelimitedPreview("a\tb\n1\t2,3", "\t").rows, [["a", "b"], ["1", "2,3"]]);
  assert.ok(parseDelimitedPreview('a,b\n"unclosed', ",").truncated);
  assert.ok(parseDelimitedPreview("a,b,c", ",", { maxColumns: 2 }).truncated);
});

test("cell search wraps both ways across ragged rows and sticky headers", () => {
  const rows = [["Name", "备注"], ["one"], ["two", "Name 2", "Name 3"]];
  const first = findCell(rows, "name", false);
  const last = findCell(rows, "name", true, first);
  assert.deepEqual(first, { row:0, column:0, query:"name" });
  assert.deepEqual(last, { row:2, column:2, query:"name" });
  assert.deepEqual(findCell(rows, "NAME", false, last), first);
  assert.deepEqual(findCell(rows, "name", true, last), { row:2, column:1, query:"name" });
  assert.deepEqual(findCell(rows, "备注", true, last), { row:0, column:1, query:"备注" });
  assert.equal(findCell(rows, "missing", false), undefined);
  assert.equal(findCell(rows, "", false), undefined);
});

test("diagram previews skip metadata, remote resources and oversized input", () => {
  assert.ok(safeDiagram("flowchart LR\nA[简策] --> B[查看]"));
  for (const source of ["---\nconfig:\n---", "%%{init: {}}%%", "click A https://example.org",
    "<img src='x'>", "A@{ img: 'a' }", "url(file:///tmp/img)", "x".repeat(65537)]) {
    assert.ok(!safeDiagram(source));
  }
});

test("markdown relative path resolution enforces workspace boundaries and rejects schemes", () => {
  assert.equal(resolveMarkdownPath("docs/guide.md", "./img/arch.png"), "docs/img/arch.png");
  assert.equal(resolveMarkdownPath("docs/sub/guide.md", "../README.md#intro"), "docs/README.md");
  assert.equal(resolveMarkdownPath("docs/guide.md", "../assets/%E5%9B%BE%201.svg?v=1"), "assets/图 1.svg");
  for (const unsafe of [
    "",
    "#only-anchor",
    "https://example.com/a.png",
    "http://localhost/a.png",
    "data:image/png;base64,abc",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "//cdn.example.com/x.png",
    "/etc/passwd",
    "C:\\Windows\\win.ini",
    "../../escape.md",
    "../%2e%2e/escape.md",
    "bad\0name.png",
    "%E0%A4%A",
  ]) {
    assert.equal(resolveMarkdownPath("docs/guide.md", unsafe), null, unsafe);
  }
  assert.equal(slugifyHeading(" 1. 快速上手 (Quick Start)! "), "1-快速上手-quick-start");
});
