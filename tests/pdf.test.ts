import test from "node:test";
import assert from "node:assert/strict";
import {
  PDF_MAX_READ_SIZE,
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
  pdfRestoredScrollTop,
  readBoundedRange,
  stepPdfZoom,
  visiblePdfPages,
} from "../apps/web/src/components/files/pdfLayout.ts";

test("pdfPageWidth computes fit-width and explicit zoom widths cleanly", () => {
  const fit = pdfPageWidth(832, 400, null);
  assert.equal(fit.width, 832 - 2 * PDF_PAGE_GAP);
  assert.equal(fit.scale, (832 - 2 * PDF_PAGE_GAP) / 400);

  const explicit = pdfPageWidth(832, 600, 1.5);
  assert.equal(explicit.scale, 1.5);
  assert.equal(explicit.width, 900);

  assert.equal(stepPdfZoom(PDF_MIN_ZOOM, -1), PDF_MIN_ZOOM);
  assert.equal(stepPdfZoom(PDF_MAX_ZOOM, 1), PDF_MAX_ZOOM);
  assert.equal(stepPdfZoom(1, 1), 1.25);
});

test("page offsets, virtualization window, and resize scroll restoration stay accurate", () => {
  const ratios = [1.5, 1.5, 0.75, 1.5, 1.5];
  const width = 400;
  const offsets = pdfPageOffsets(ratios, width);
  // 16 -> +616 -> 632 -> +616 -> 1248 -> +316 -> 1564 -> +616 -> 2180 -> +616 -> 2796
  assert.deepEqual(offsets, [16, 632, 1248, 1564, 2180, 2796]);
  assert.equal(currentPdfPage(offsets, ratios.length, 0), 0);
  assert.equal(currentPdfPage(offsets, ratios.length, 616), 1);
  assert.equal(currentPdfPage(offsets, ratios.length, 1550), 3);

  const visible = visiblePdfPages(ratios, offsets, 620, 400);
  assert.deepEqual(
    visible.map((p) => p.index),
    [0, 1, 2, 3],
  );

  assert.equal(pdfPageScrollTop(offsets, 2), 1232);
  assert.equal(pdfRestoredScrollTop(ratios, 800, { page: 2, offset: 50 }, 400), 2432 + 100);
  assert.equal(pdfResizedScrollTop(ratios, { top: 1282, width: 400 }, 800), 2532);
});

test("parsePdfPageInput validates and clamps 1-based user input to 0-based indices", () => {
  assert.equal(parsePdfPageInput("1", 10), 0);
  assert.equal(parsePdfPageInput(" 5 ", 10), 4);
  assert.equal(parsePdfPageInput("0", 10), 0);
  assert.equal(parsePdfPageInput("99", 10), 9);
  assert.equal(parsePdfPageInput("", 10), null);
  assert.equal(parsePdfPageInput("abc", 10), null);
  assert.equal(parsePdfPageInput("1", 0), null);
});

test("pdf search normalizes CJK wraps, hyphenated wraps, quotes, and split runs", () => {
  const text = pdfPageText([
    { str: "中", hasEOL: true },
    { str: "文", hasEOL: false },
    { str: " hyphen-", hasEOL: true },
    { str: "ated “Quote” İ", hasEOL: false },
  ]);
  assert.equal(pdfFindIncludes(text, "中文"), true);
  assert.equal(pdfFindIncludes(text, "hyphenated"), true);
  assert.equal(pdfFindIncludes(text, '"quote" i'), true);
  assert.equal(pdfFindIncludes(text, "missing"), false);

  const runs = ["Hel", "lo ", "Wor", "ld"];
  assert.deepEqual(pdfFindMatchRuns(runs, "lo wor"), [false, true, true, false]);
});

test("readBoundedRange enforces 4 MiB max read size and handles abort cleanly", async () => {
  const total = PDF_MAX_READ_SIZE + 512 * 1024;
  const backing = new Uint8Array(total);
  for (let i = 0; i < total; i++) backing[i] = i & 0xff;

  const calls: Array<{ offset: number; length: number }> = [];
  const read = async (offset: number, length: number) => {
    calls.push({ offset, length });
    assert.ok(length <= PDF_MAX_READ_SIZE);
    return backing.slice(offset, offset + length).buffer;
  };

  const result = await readBoundedRange(read, 0, total);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls, [
    { offset: 0, length: PDF_MAX_READ_SIZE },
    { offset: PDF_MAX_READ_SIZE, length: 512 * 1024 },
  ]);
  assert.equal(result.byteLength, total);
  assert.deepEqual(result.slice(0, 16), backing.slice(0, 16));
  assert.deepEqual(result.slice(-16), backing.slice(-16));

  const controller = new AbortController();
  let abortedCalls = 0;
  const abortingRead = async (offset: number, length: number) => {
    abortedCalls++;
    controller.abort();
    return backing.slice(offset, offset + length).buffer;
  };
  await assert.rejects(
    readBoundedRange(abortingRead, 0, total, { signal: controller.signal }),
    (err: unknown) => err instanceof DOMException && err.name === "AbortError",
  );
  assert.equal(abortedCalls, 1);

  await assert.rejects(
    readBoundedRange(async () => new ArrayBuffer(4), 0, 16),
    /Unexpected EOF/,
  );
});