import { useEffect, type Dispatch } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Action, Destination } from "./tabs";

type Point = [number, number];
type Target = { destination: Destination; pane: HTMLElement; tab?: HTMLElement; after?: boolean };

function target(x:number, y:number): Target | undefined {
  const hit = document.elementFromPoint(x, y);
  const pane = hit?.closest<HTMLElement>(".pane");
  if (!pane || !hit) return;
  const group = pane.dataset.group === "1" ? 1 : 0;
  if (hit.closest(".titlebar")) {
    const strip = pane.querySelector<HTMLElement>(".tabstrip")!;
    const rect = strip.getBoundingClientRect();
    if (x < rect.left + 16) strip.scrollLeft -= 12;
    if (x > rect.right - 16) strip.scrollLeft += 12;
    const tabs = Array.from(strip.querySelectorAll<HTMLElement>("[data-tab-id]"));
    const before = tabs.find(el => {
      const box = el.getBoundingClientRect();
      return x < box.left + box.width / 2;
    });
    return { pane, tab:before ?? tabs.at(-1), after:!before,
      destination:{ group, before:before ? Number(before.dataset.tabId) : undefined } };
  }
  const rect = pane.getBoundingClientRect();
  const drawerWidth = parseFloat(getComputedStyle(pane).getPropertyValue("--drawer-width")) || 0;
  const leftInset = pane.classList.contains("has-drawer-left") ? drawerWidth : 0;
  const rightInset = pane.classList.contains("has-drawer-right") ? drawerWidth : 0;
  const usable = Math.max(1, rect.width - leftInset - rightInset);
  const offset = (x - rect.left - leftInset) / usable;
  const edge = !pane.closest(".dual") && pane.querySelector(".tab") ?
    offset < 0.24 ? "left" : offset > 0.76 ? "right" : undefined : undefined;
  return { pane, destination:{ group, edge } };
}

// Wry reports AppKit points and GTK widget units directly. WebView2 reports device pixels.
function nativeTarget([x,y]: Point) {
  const factor = /Win/.test(navigator.platform) ? window.devicePixelRatio : 1;
  return target(x / factor, y / factor);
}
export const dropDestination = (position:Point | null) => position ? nativeTarget(position)?.destination : undefined;

function mark(hit?:Target) {
  document.querySelector(".drop-before, .drop-after")?.classList.remove("drop-before", "drop-after");
  document.querySelector("[data-drop]")?.removeAttribute("data-drop");
  if (hit?.tab) hit.tab.classList.add(hit.after ? "drop-after" : "drop-before");
  else if (hit) hit.pane.dataset.drop = hit.destination.edge ?? "open";
}

// Pointer events keep internal tab and tree drags separate from native Finder/Explorer drops.
export function useDrops(dispatch: Dispatch<Action>) {
  useEffect(() => {
    const unlisten = getCurrentWindow().listen<Point | null>("drag-position", e => mark(e.payload ? nativeTarget(e.payload) : undefined));
    let start: { source: HTMLElement; path?: string; id: number; x: number; y: number; moving:boolean } | undefined;
    let skipClick = false;
    function down(e:PointerEvent) {
      skipClick = false;
      if (e.button !== 0 || e.ctrlKey || e.metaKey || (e.target as Element).closest("button")) return;
      const source = e.composedPath().find((node): node is HTMLElement =>
        node instanceof HTMLElement && (node.hasAttribute("data-tab-id") || !!node.dataset.itemPath && !node.dataset.itemPath.endsWith("/")));
      if (!source) return;
      start = { source, path:source.dataset.itemPath, id:e.pointerId, x:e.clientX, y:e.clientY, moving:false };
    }
    function move(e:PointerEvent) {
      if (!start || e.pointerId !== start.id) return;
      if (!start.moving) {
        if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < 6) return;
        start.moving = true;
        if (start.source.hasAttribute("data-tab-id")) start.source.classList.add("moving");
        document.body.classList.add("dragging-tab");
        // A virtualized tree row can disappear before the drag threshold is crossed.
        if (e.isTrusted && start.source.isConnected) start.source.setPointerCapture(e.pointerId);
      }
      e.preventDefault();
      mark(target(e.clientX, e.clientY));
    }
    function cancel() {
      if (start?.moving) {
        start.source.classList.remove("moving");
        document.body.classList.remove("dragging-tab");
        skipClick = true;
      }
      start = undefined;
      mark();
    }
    function up(e:PointerEvent) {
      if (!start || e.pointerId !== start.id) return;
      const { source, moving, path } = start;
      cancel();
      if (!moving) return;
      const hit = target(e.clientX, e.clientY);
      if (!hit) return;
      const { destination } = hit;
      if (path) dispatch({ type:"open", path, destination });
      else if (destination.edge || source.closest(".pane") !== hit.pane || document.elementFromPoint(e.clientX,e.clientY)?.closest(".titlebar"))
        dispatch({ type:"move", id:Number(source.dataset.tabId), destination });
    }
    const click = (e:MouseEvent) => { if (skipClick && e.detail) { e.preventDefault(); e.stopPropagation(); skipClick = false; } };
    const escape = (e:KeyboardEvent) => { if (e.key === "Escape") cancel(); };
    const native = (e:DragEvent) => { if (start) e.preventDefault(); };
    const events = { pointerdown:down, pointermove:move, pointerup:up, pointercancel:cancel, blur:cancel, click, keydown:escape, dragstart:native };
    for (const [event, fn] of Object.entries(events)) window.addEventListener(event, fn as EventListener, event !== "blur");
    return () => {
      cancel();
      void unlisten.then(stop => stop());
      for (const [event, fn] of Object.entries(events)) window.removeEventListener(event, fn as EventListener, event !== "blur");
    };
  }, [dispatch]);
}
