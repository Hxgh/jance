import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useMessages } from "../core/i18n";
import type { DrawerSide } from "../core/layout";

export type FileExplorerPaneMode = "files" | "diff";

type Props = {
  open: boolean;
  side: DrawerSide;
  mode?: FileExplorerPaneMode;
  children: ReactNode;
  /** Reports effective rendered width (including CSS max-width clamping) so
   *  the host reserves pane body inset below the 2-layer header. */
  onWidthChange?: (width: number) => void;
  storageKey?: string;
  minWidth?: number;
  maxWidth?: number;
};

/**
 * Window-level explorer drawer shared by file and diff trees. Can dock on the
 * left (default) or right below Layer 2 without duplicating trees in split view.
 */
export function FileExplorerPane({
  open,
  side,
  mode = "files",
  children,
  onWidthChange,
  storageKey = "jance.file-explorer.width",
  minWidth = 220,
  maxWidth = 520,
}: Props) {
  const t = useMessages();
  const [width, setWidth] = useState(() => {
    const value = Number(localStorage.getItem(storageKey));
    return Number.isFinite(value) && value >= minWidth && value <= maxWidth ? value : 268;
  });
  const pane = useRef<HTMLElement>(null);
  const start = useRef<{ x: number; width: number } | null>(null);
  const resize = useCallback((event: PointerEvent) => {
    const state = start.current;
    if (!state) return;
    const delta = side === "left" ? event.clientX - state.x : state.x - event.clientX;
    setWidth(Math.min(maxWidth, Math.max(minWidth, state.width + delta)));
  }, [maxWidth, minWidth, side]);
  useEffect(() => {
    const stop = () => { start.current = null; };
    if (!open) { stop(); return; }
    window.addEventListener("pointermove", resize);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    return () => {
      window.removeEventListener("pointermove", resize);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
  }, [open, resize]);
  useLayoutEffect(() => {
    if (!open || !pane.current) {
      onWidthChange?.(0);
      return;
    }
    const el = pane.current;
    const report = () => onWidthChange?.(Math.round(el.getBoundingClientRect().width));
    report();
    const observer = new ResizeObserver(report);
    observer.observe(el);
    return () => {
      observer.disconnect();
      onWidthChange?.(0);
    };
  }, [open, side, onWidthChange]);
  useEffect(() => { localStorage.setItem(storageKey, String(Math.round(width))); }, [storageKey, width]);
  if (!open) return null;
  return <aside ref={pane} className="file-explorer-pane" data-mode={mode} data-side={side} style={{ width }}>
    <div className="file-explorer-resize" role="separator" aria-orientation="vertical" tabIndex={0}
      aria-label={t("resize")} aria-valuemin={minWidth} aria-valuemax={maxWidth} aria-valuenow={width} onPointerDown={event => {
        event.preventDefault();
        start.current = { x: event.clientX, width: event.currentTarget.parentElement!.getBoundingClientRect().width };
        event.currentTarget.setPointerCapture(event.pointerId);
      }} onKeyDown={event => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          const grow = (side === "left" && event.key === "ArrowRight") || (side === "right" && event.key === "ArrowLeft");
          setWidth(value => Math.min(maxWidth, Math.max(minWidth, value + (grow ? 16 : -16))));
        }
      }} />
    <div className="file-explorer-content">{children}</div>
  </aside>;
}
