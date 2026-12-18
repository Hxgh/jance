import {
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { Tooltip } from "~/components/ui/tooltip";
import { isScopedSelectAllEvent } from "./fileSurfaceChrome";
import { parseDelimitedPreview } from "../../../../../packages/shared/src/delimitedPreview.ts";
import "./delimitedTable.css";

export type TableMatch = { row: number; column: number; query: string };

const MAX_TEXT_LENGTH = 8 * 1024 * 1024;
const MAX_ROWS = 500_000;
const MAX_COLUMNS = 1_024;
const MAX_CELL_LENGTH = 65_536;
const MAX_CELLS = 2_000_000;

const MAX_TRACK_HEIGHT = 4_000_000;
const BASE_ROW_HEIGHT = 29;
const DEFAULT_HEADER_HEIGHT = 36;
const LINE_HEIGHT = 18;
const CELL_VERTICAL_PADDING = 11;
const CELL_HORIZONTAL_PADDING = 25;
const MIN_COL_WIDTH = 88;
const MAX_COL_WIDTH = 320;
const DOM_MEASURE_MAX_COLUMNS = 30;
const SAMPLE_MEASURE_ROWS = 20;
const MEASURE_SAMPLE_CHARS = 512;
const OVERSCAN_ROWS = 6;
const OVERSCAN_COLS = 2;
const MAX_OFFSCREEN_CACHE = 1_024;
const MAX_CANDIDATES_PER_ROW = 4;
const MAX_TOOLTIP_CHARS = 1_024;

export interface DelimitedTablePreviewProps {
  readonly text: string;
  readonly delimiter: "," | "\t";
  readonly findRef: React.Ref<(query: string, previous: boolean) => void>;
  readonly findCell: (rows: readonly (readonly string[])[], query: string, previous: boolean, current?: TableMatch) => TableMatch | undefined;
}

interface ParsedTable {
  rows: string[][];
  columnCount: number;
}

function parseTable(text: string, delimiter: "," | "\t"): ParsedTable {
  if (text.length > MAX_TEXT_LENGTH) {
    throw new Error("Delimited text exceeds maximum preview size.");
  }
  if (text.includes("\0")) {
    throw new Error("Binary content cannot be rendered as a delimited table.");
  }
  const parsed = parseDelimitedPreview(text, delimiter, {
    maxRows: MAX_ROWS,
    maxColumns: MAX_COLUMNS,
    maxCellLength: MAX_CELL_LENGTH,
    detectCsv: delimiter === ",",
    stripBom: true,
    inputComplete: true,
  });
  if (parsed.truncated) {
    throw new Error("Delimited table exceeds safe preview bounds or contains an unclosed quote.");
  }
  let columnCount = 0;
  let totalCells = 0;
  for (let i = 0; i < parsed.rows.length; i++) {
    const len = parsed.rows[i]!.length;
    if (len > columnCount) columnCount = len;
    totalCells += len;
    if (totalCells > MAX_CELLS) {
      throw new Error("Delimited table exceeds maximum cell count.");
    }
  }
  if (columnCount > MAX_COLUMNS) {
    throw new Error("Delimited table exceeds maximum column count.");
  }
  if (parsed.rows.length > 0 && columnCount === 0) {
    columnCount = 1;
  }
  return { rows: parsed.rows, columnCount };
}

function columnLabel(index: number): string {
  let label = "";
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    label = String.fromCharCode(65 + ((value - 1) % 26)) + label;
  }
  return label;
}

function formatCell(value: string): string {
  return value.includes("\r") ? value.replace(/\r\n?/g, "\n") : value;
}

function truncateSample(value: string, limit = MEASURE_SAMPLE_CHARS): string {
  const normalized = formatCell(value);
  return normalized.length > limit ? normalized.slice(0, limit) : normalized;
}

function estimateCellLines(text: string, innerWidth: number): number {
  const width = Math.max(24, innerWidth);
  const charsPerLine = Math.max(1, Math.floor(width / 7.5));
  let lines = 0;
  let lineStart = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i === text.length || text.charCodeAt(i) === 10) {
      const segLen = i - lineStart;
      lines += segLen === 0 ? 1 : Math.ceil(segLen / charsPerLine);
      lineStart = i + 1;
    }
  }
  return Math.max(1, lines);
}

function estimateRowHeight(row: readonly string[], colWidths: readonly number[]): number {
  let maxLines = 1;
  const limit = Math.min(row.length, colWidths.length);
  for (let c = 0; c < limit; c++) {
    const raw = row[c];
    if (!raw) continue;
    const innerWidth = Math.max(24, colWidths[c]! - CELL_HORIZONTAL_PADDING);
    if (!raw.includes("\n") && !raw.includes("\r") && raw.length * 8.5 <= innerWidth) continue;
    const lines = estimateCellLines(formatCell(raw), innerWidth);
    if (lines > maxLines) maxLines = lines;
  }
  return maxLines <= 1 ? BASE_ROW_HEIGHT : Math.max(BASE_ROW_HEIGHT, maxLines * LINE_HEIGHT + CELL_VERTICAL_PADDING);
}

function estimateColumnWidths(
  rows: readonly (readonly string[])[],
  columnCount: number,
  available: number,
): number[] {
  if (columnCount === 0) return [];
  const widths = new Array<number>(columnCount).fill(MIN_COL_WIDTH);
  const sampleCount = Math.min(rows.length, SAMPLE_MEASURE_ROWS + 1);
  for (let r = 0; r < sampleCount; r++) {
    const row = rows[r]!;
    const limit = Math.min(columnCount, row.length);
    for (let c = 0; c < limit; c++) {
      const raw = row[c];
      if (!raw) continue;
      let maxSeg = 0;
      let seg = 0;
      const scanLen = Math.min(raw.length, 256);
      for (let i = 0; i < scanLen; i++) {
        const code = raw.charCodeAt(i);
        if (code === 10 || code === 13) {
          if (seg > maxSeg) maxSeg = seg;
          seg = 0;
        } else {
          seg++;
        }
      }
      if (seg > maxSeg) maxSeg = seg;
      const est = Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, Math.ceil(maxSeg * 7.5 + CELL_HORIZONTAL_PADDING + 4)));
      if (est > widths[c]!) widths[c] = est;
    }
  }
  let total = 0;
  for (let c = 0; c < columnCount; c++) total += widths[c]!;
  if (available > total && columnCount > 0) {
    const extra = (available - total) / columnCount;
    for (let c = 0; c < columnCount; c++) widths[c] = Math.floor(widths[c]! + extra);
  }
  return widths;
}

function findOffsetIndex(offsets: readonly number[], target: number): number {
  let low = 0;
  let high = offsets.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (offsets[mid]! <= target) low = mid;
    else high = mid - 1;
  }
  return low;
}

class RowHeightTree {
  readonly length: number;
  private readonly values: Float64Array;
  private readonly tree: Float64Array;
  private readonly topBit: number;
  total: number;

  constructor(initial: Float64Array) {
    const n = initial.length;
    this.length = n;
    this.values = initial;
    this.tree = new Float64Array(n + 1);
    let total = 0;
    for (let i = 0; i < n; i++) {
      const val = initial[i]!;
      total += val;
      const idx = i + 1;
      this.tree[idx]! += val;
      const parent = idx + (idx & -idx);
      if (parent <= n) this.tree[parent]! += this.tree[idx]!;
    }
    this.total = total;
    let bit = 1;
    while (bit << 1 <= n) bit <<= 1;
    this.topBit = n > 0 ? bit : 0;
  }

  get(index: number): number {
    return this.values[index] ?? 0;
  }

  set(index: number, nextHeight: number): number {
    const prev = this.values[index]!;
    const delta = nextHeight - prev;
    if (delta === 0) return 0;
    this.values[index] = nextHeight;
    this.total += delta;
    for (let idx = index + 1; idx <= this.length; idx += idx & -idx) {
      this.tree[idx]! += delta;
    }
    return delta;
  }

  prefixSum(count: number): number {
    let sum = 0;
    for (let idx = Math.min(count, this.length); idx > 0; idx -= idx & -idx) {
      sum += this.tree[idx]!;
    }
    return sum;
  }

  findIndexAt(target: number): number {
    if (this.length === 0 || target <= 0) return 0;
    if (target >= this.total) return this.length - 1;
    let idx = 0;
    let sum = 0;
    for (let bit = this.topBit; bit > 0; bit >>= 1) {
      const next = idx + bit;
      if (next <= this.length && sum + this.tree[next]! <= target) {
        idx = next;
        sum += this.tree[next]!;
      }
    }
    return Math.min(this.length - 1, idx);
  }
}

export default function DelimitedTablePreview({ text, delimiter, findRef, findCell }: DelimitedTablePreviewProps) {
  const { rows, columnCount } = useMemo(() => parseTable(text, delimiter), [text, delimiter]);
  const headerRow = rows[0];
  const dataRowCount = Math.max(0, rows.length - 1);

  const scrollRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLTableElement>(null);
  const probeRef = useRef<HTMLDivElement>(null);
  const rowElementsRef = useRef(new Map<number, HTMLDivElement>());

  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const [headerHeight, setHeaderHeight] = useState(DEFAULT_HEADER_HEIGHT);
  const [match, setMatch] = useState<TableMatch>();
  const [measureTick, setMeasureTick] = useState(0);
  const [colMeasurement, setColMeasurement] = useState<{
    rows: string[][];
    available: number;
    widths: number[];
  } | null>(null);

  const rowHeaderWidth = Math.max(48, 20 + 8 * String(Math.max(1, dataRowCount)).length);
  const available = Math.max(0, viewport.width - rowHeaderWidth);

  const fallbackWidths = useMemo(
    () => estimateColumnWidths(rows, columnCount, available),
    [rows, columnCount, available],
  );

  const needDomMeasure =
    columnCount > 0 &&
    columnCount <= DOM_MEASURE_MAX_COLUMNS &&
    viewport.width > 0 &&
    (colMeasurement === null || colMeasurement.rows !== rows || colMeasurement.available !== available);

  const colWidths =
    columnCount <= DOM_MEASURE_MAX_COLUMNS && colMeasurement && colMeasurement.rows === rows
      ? colMeasurement.widths
      : fallbackWidths;

  const { colOffsets, totalColsWidth } = useMemo(() => {
    const offsets = new Array<number>(columnCount + 1);
    offsets[0] = 0;
    for (let c = 0; c < columnCount; c++) {
      offsets[c + 1] = offsets[c]! + (colWidths[c] ?? MIN_COL_WIDTH);
    }
    return { colOffsets: offsets, totalColsWidth: offsets[columnCount] ?? 0 };
  }, [colWidths, columnCount]);

  const rowTree = useMemo(() => {
    const initial = new Float64Array(dataRowCount);
    for (let r = 0; r < dataRowCount; r++) {
      initial[r] = estimateRowHeight(rows[r + 1]!, colWidths);
    }
    return new RowHeightTree(initial);
  }, [rows, dataRowCount, colWidths]);

  const offscreenHeights = useMemo(() => new Map<number, number>(), [rowTree]);
  useLayoutEffect(() => { setMatch(undefined); }, [rows]);

  // Observe the .scroll-view viewport dimensions.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      const width = el.clientWidth;
      const height = el.clientHeight;
      setViewport((old) => (old.width === width && old.height === height ? old : { width, height }));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Measure natural column widths from the hidden sample table for <= 30 columns.
  useLayoutEffect(() => {
    if (!needDomMeasure || !measureRef.current) return;
    const ths = measureRef.current.querySelectorAll<HTMLTableCellElement>("thead th");
    if (ths.length !== columnCount) return;
    const widths = Array.from(ths, (th) => {
      const cssWidth = Number.parseFloat(getComputedStyle(th).width);
      const raw = Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : th.offsetWidth;
      return Math.max(MIN_COL_WIDTH, Math.ceil(raw));
    });
    let sum = 0;
    let clampedSum = 0;
    for (let i = 0; i < widths.length; i++) {
      sum += widths[i]!;
      clampedSum += Math.min(MAX_COL_WIDTH, widths[i]!);
    }
    if (sum > available + widths.length && sum > clampedSum) {
      const excess = sum - clampedSum;
      const room = Math.max(0, available - clampedSum);
      for (let i = 0; i < widths.length; i++) {
        const clamped = Math.min(MAX_COL_WIDTH, widths[i]!);
        const over = widths[i]! - clamped;
        widths[i] = clamped + (over > 0 && room > 0 ? Math.floor((room * over) / excess) : 0);
      }
    }
    setColMeasurement({ rows, available, widths });
  }, [needDomMeasure, rows, available, columnCount]);

  // Keep virtual track height within browser layout limits while staying 1:1 for normal files.
  void measureTick;
  const totalBodyHeight = rowTree.total;
  const bodyViewportHeight = Math.max(1, (viewport.height || 600) - headerHeight);
  const trackHeight = Math.min(totalBodyHeight, MAX_TRACK_HEIGHT);
  const isScaled = totalBodyHeight > MAX_TRACK_HEIGHT;
  const maxTrackScroll = Math.max(1, trackHeight - bodyViewportHeight);
  const maxLogicalScroll = Math.max(1, totalBodyHeight - bodyViewportHeight);
  const effectiveScrollTop = Math.max(0, Math.min(scroll.top, maxTrackScroll));
  const logicalTop = isScaled ? (effectiveScrollTop / maxTrackScroll) * maxLogicalScroll : effectiveScrollTop;
  const scrollScale = isScaled ? maxLogicalScroll / maxTrackScroll : 1;

  useImperativeHandle(findRef, () => (query, previous) => {
    const hit = findCell(rows, query, previous, match);
    setMatch(hit);
    const el = scrollRef.current;
    if (!hit || !el) return;
    const { row, column } = hit;
    const left = colOffsets[column];
    const width = colWidths[column];
    if (left < el.scrollLeft || left + width > el.scrollLeft + available) {
      el.scrollLeft = Math.max(0, left - Math.max(0, available - width) / 2);
    }
    if (row > 0) {
      const top = rowTree.prefixSum(row - 1);
      const space = Math.max(0, bodyViewportHeight - rowTree.get(row - 1));
      el.scrollTop = Math.max(0, top - space / 2) / scrollScale;
    }
  });

  const firstVisibleRow = dataRowCount > 0 ? rowTree.findIndexAt(logicalTop) : 0;
  const lastVisibleRow = dataRowCount > 0 ? rowTree.findIndexAt(logicalTop + bodyViewportHeight) : -1;
  const startRow = dataRowCount > 0 ? Math.max(0, firstVisibleRow - OVERSCAN_ROWS) : 0;
  const endRow = dataRowCount > 0 ? Math.min(dataRowCount - 1, lastVisibleRow + OVERSCAN_ROWS) : -1;
  const sliceTop =
    dataRowCount > 0
      ? isScaled
        ? effectiveScrollTop + (rowTree.prefixSum(startRow) - logicalTop)
        : rowTree.prefixSum(startRow)
      : 0;

  const effectiveScrollLeft = Math.max(0, scroll.left);
  const visibleDataWidth = Math.max(0, (viewport.width || 800) - rowHeaderWidth);
  const firstVisibleCol = columnCount > 0 ? findOffsetIndex(colOffsets, effectiveScrollLeft) : 0;
  const lastVisibleCol =
    columnCount > 0 ? findOffsetIndex(colOffsets, effectiveScrollLeft + visibleDataWidth) : -1;
  const firstCol = columnCount > 0 ? Math.max(0, firstVisibleCol - OVERSCAN_COLS) : 0;
  const lastCol = columnCount > 0 ? Math.min(columnCount, lastVisibleCol + 1 + OVERSCAN_COLS) : 0;
  const leftSpacer = colOffsets[firstCol] ?? 0;
  const rightSpacer = Math.max(0, totalColsWidth - (colOffsets[lastCol] ?? 0));
  const hasHiddenCols = firstCol > 0 || lastCol < columnCount;
  const stageWidth = Math.max(viewport.width, rowHeaderWidth + totalColsWidth);

  // Measure sticky header and mounted row heights (including off-screen columns when overflowing).
  useLayoutEffect(() => {
    const headerEl = headerRef.current;
    if (headerEl) {
      const nextHeaderHeight = Math.max(DEFAULT_HEADER_HEIGHT, headerEl.offsetHeight);
      setHeaderHeight((old) => (Math.abs(old - nextHeaderHeight) < 1 ? old : nextHeaderHeight));
    }

    const scrollEl = scrollRef.current;
    if (scrollEl) {
      const domTop = scrollEl.scrollTop;
      const domLeft = scrollEl.scrollLeft;
      if (Math.abs(domTop - scroll.top) >= 1 || Math.abs(domLeft - scroll.left) >= 1) {
        setScroll({ top: domTop, left: domLeft });
      }
    }

    if (endRow < startRow) return;

    const cache = offscreenHeights;
    const probe = probeRef.current;
    if (hasHiddenCols && probe) {
      const probeNodes: Array<{ row: number; node: HTMLDivElement }> = [];
      const fragment = document.createDocumentFragment();
      for (let r = startRow; r <= endRow; r++) {
        if (cache.has(r)) continue;
        const row = rows[r + 1]!;
        const candidates: Array<{ col: number; text: string; est: number }> = [];
        const limit = Math.min(row.length, columnCount);
        for (let c = 0; c < limit; c++) {
          if (c >= firstCol && c < lastCol) continue;
          const raw = row[c];
          if (!raw) continue;
          const innerWidth = Math.max(24, colWidths[c]! - CELL_HORIZONTAL_PADDING);
          if (!raw.includes("\n") && !raw.includes("\r") && raw.length * 9 <= innerWidth) continue;
          const formatted = formatCell(raw);
          const est = estimateCellLines(formatted, innerWidth);
          if (est <= 1) continue;
          if (candidates.length < MAX_CANDIDATES_PER_ROW) {
            candidates.push({ col: c, text: formatted, est });
          } else {
            let minIdx = 0;
            for (let k = 1; k < candidates.length; k++) {
              if (candidates[k]!.est < candidates[minIdx]!.est) minIdx = k;
            }
            if (est > candidates[minIdx]!.est) {
              candidates[minIdx] = { col: c, text: formatted, est };
            }
          }
        }
        if (candidates.length === 0) {
          cache.set(r, BASE_ROW_HEIGHT);
          continue;
        }
        cache.set(r, BASE_ROW_HEIGHT);
        for (const cand of candidates) {
          const cellNode = document.createElement("div");
          cellNode.className = "delimited-cell";
          cellNode.style.width = `${colWidths[cand.col]}px`;
          cellNode.textContent = cand.text;
          fragment.append(cellNode);
          probeNodes.push({ row: r, node: cellNode });
        }
      }
      if (probeNodes.length > 0) {
        probe.replaceChildren(fragment);
        for (const entry of probeNodes) {
          const height = Math.max(BASE_ROW_HEIGHT, entry.node.offsetHeight);
          const current = cache.get(entry.row) ?? BASE_ROW_HEIGHT;
          if (height > current) cache.set(entry.row, height);
        }
        probe.replaceChildren();
      }
      while (cache.size > MAX_OFFSCREEN_CACHE) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
    }

    let deltaAbove = 0;
    let changed = false;
    for (let r = startRow; r <= endRow; r++) {
      const rowEl = rowElementsRef.current.get(r);
      if (!rowEl) continue;
      if (hasHiddenCols) {
        const minH = cache.get(r);
        if (minH && minH > BASE_ROW_HEIGHT) {
          rowEl.style.minHeight = `${minH}px`;
        }
      }
      const measured = rowEl.offsetHeight;
      if (measured > 0) {
        const prev = rowTree.get(r);
        if (Math.abs(measured - prev) >= 1) {
          const delta = rowTree.set(r, measured);
          if (r < firstVisibleRow) deltaAbove += delta;
          changed = true;
        }
      }
    }

    if (changed) {
      if (deltaAbove !== 0 && scrollEl && scrollEl.scrollTop > 0) {
        const nextTop = Math.max(0, scrollEl.scrollTop + deltaAbove / scrollScale);
        scrollEl.scrollTop = nextTop;
        setScroll((old) => ({ ...old, top: scrollEl.scrollTop }));
      }
      setMeasureTick((v) => v + 1);
    }
  });

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isScopedSelectAllEvent(event)) {
      const tableEl = tableRef.current;
      const selection = tableEl?.ownerDocument.getSelection();
      if (!tableEl || !selection) return;
      event.preventDefault();
      selection.selectAllChildren(tableEl);
      return;
    }
    const el = scrollRef.current;
    if (!el || !isScaled || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = Math.max(1, BASE_ROW_HEIGHT / scrollScale);
      el.scrollTop += event.key === "ArrowDown" ? step : -step;
    } else if (event.key === "PageDown" || event.key === "PageUp" || (event.key === " " && event.target === el)) {
      event.preventDefault();
      const dir = event.key === "PageUp" || (event.key === " " && event.shiftKey) ? -1 : 1;
      el.scrollTop += dir * Math.max(1, bodyViewportHeight / scrollScale);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      el.scrollTop = event.key === "Home" ? 0 : el.scrollHeight;
    }
  };

  const handleCopy = (event: ClipboardEvent<HTMLDivElement>) => {
    const tableEl = tableRef.current;
    const selection = tableEl?.ownerDocument.getSelection();
    if (!tableEl || !selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (
      range.startContainer === tableEl &&
      range.startOffset === 0 &&
      range.endContainer === tableEl &&
      range.endOffset === tableEl.childNodes.length
    ) {
      event.preventDefault();
      event.clipboardData.setData("text/plain", text);
    }
  };

  if (rows.length === 0) {
    return <div ref={scrollRef} className="scroll-view delimited-table-scroll" tabIndex={0} />;
  }

  const visibleColumns: number[] = [];
  for (let c = firstCol; c < lastCol; c++) visibleColumns.push(c);

  const renderedRows: number[] = [];
  for (let r = startRow; r <= endRow; r++) renderedRows.push(r);

  const tableStyle = {
    width: stageWidth,
    "--delimited-header-height": `${headerHeight}px`,
  } as CSSProperties;

  return (
    <div
      ref={scrollRef}
      tabIndex={0}
      className="scroll-view delimited-table-scroll"
      onKeyDown={handleKeyDown}
      onCopy={handleCopy}
      onScroll={(event) => {
        const node = event.currentTarget;
        const top = node.scrollTop;
        const left = node.scrollLeft;
        setScroll((old) => (old.top === top && old.left === left ? old : { top, left }));
      }}
    >
      {needDomMeasure ? (
        <table
          ref={measureRef}
          aria-hidden="true"
          className="delimited-measure-table"
          style={available > 0 ? { minWidth: available } : undefined}
        >
          <thead>
            <tr>
              {Array.from({ length: columnCount }, (_, col) => {
                const raw = headerRow?.[col];
                const label = raw !== undefined ? truncateSample(raw) : columnLabel(col);
                return <th key={col}>{label}</th>;
              })}
            </tr>
          </thead>
          <tbody>
            {rows.slice(1, SAMPLE_MEASURE_ROWS + 1).map((row, rowIdx) => (
              <tr key={rowIdx}>
                {Array.from({ length: columnCount }, (_, col) => (
                  <td key={col}>{row[col] ? truncateSample(row[col]!) : ""}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      <div ref={probeRef} aria-hidden="true" className="delimited-probe" />

      <div
        ref={tableRef}
        role="table"
        aria-rowcount={rows.length}
        aria-colcount={columnCount}
        className="delimited-table"
        style={tableStyle}
      >
        <div ref={headerRef} role="row" aria-rowindex={1} className="delimited-header-row">
          <div className="delimited-corner" style={{ width: rowHeaderWidth }} aria-hidden="true" />
          {leftSpacer > 0 ? <div style={{ width: leftSpacer, flexShrink: 0 }} /> : null}
          {visibleColumns.map((col) => {
            const raw = headerRow?.[col];
            const label = raw !== undefined ? formatCell(raw) : columnLabel(col);
            const cell = (
              <div
                key={col}
                role="columnheader"
                data-match={match?.row === 0 && match.column === col || undefined}
                aria-colindex={col + 1}
                className="delimited-header-cell"
                style={{ width: colWidths[col] }}
              >
                {label}
              </div>
            );
            if (!label) return cell;
            const tip = label.length > MAX_TOOLTIP_CHARS ? `${label.slice(0, MAX_TOOLTIP_CHARS)}…` : label;
            return (
              <Tooltip key={col} label={tip}>
                {cell}
              </Tooltip>
            );
          })}
          {rightSpacer > 0 ? <div style={{ width: rightSpacer, flexShrink: 0 }} /> : null}
          <div className="delimited-toggle-spacer" aria-hidden="true" />
        </div>

        <div role="rowgroup" className="delimited-body" style={{ height: trackHeight }}>
          {dataRowCount > 0 ? (
            <div className="delimited-rows" style={{ top: sliceTop }}>
              {renderedRows.map((rowIndex) => {
                const row = rows[rowIndex + 1]!;
                const minHeight = hasHiddenCols ? offscreenHeights.get(rowIndex) : undefined;
                return (
                  <div
                    key={rowIndex}
                    ref={(node) => {
                      if (node) rowElementsRef.current.set(rowIndex, node);
                      else rowElementsRef.current.delete(rowIndex);
                    }}
                    role="row"
                    aria-rowindex={rowIndex + 2}
                    className={rowIndex % 2 === 1 ? "delimited-row is-alt" : "delimited-row"}
                    style={minHeight && minHeight > BASE_ROW_HEIGHT ? { minHeight } : undefined}
                  >
                    <div
                      role="rowheader"
                      className="delimited-row-number"
                      style={{ width: rowHeaderWidth }}
                    >
                      <span className="delimited-row-number-label">{rowIndex + 1}</span>
                    </div>
                    {leftSpacer > 0 ? <div style={{ width: leftSpacer, flexShrink: 0 }} /> : null}
                    {visibleColumns.map((col) => {
                      const raw = row[col];
                      return (
                        <div
                          key={col}
                          role="cell"
                          data-match={match?.row === rowIndex + 1 && match.column === col || undefined}
                          aria-colindex={col + 1}
                          className="delimited-cell"
                          style={{ width: colWidths[col] }}
                        >
                          {raw ? formatCell(raw) : ""}
                        </div>
                      );
                    })}
                    {rightSpacer > 0 ? <div style={{ width: rightSpacer, flexShrink: 0 }} /> : null}
                    <div className="delimited-toggle-spacer" aria-hidden="true" />
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
