import { useSyncExternalStore } from "react";

export type DrawerSide = "left" | "right";
const STORAGE_KEY = "jance.drawer.side";

function subscribe(callback: () => void) {
  window.addEventListener("drawer-side", callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener("drawer-side", callback);
    window.removeEventListener("storage", callback);
  };
}

export function getDrawerSide(): DrawerSide {
  return localStorage.getItem(STORAGE_KEY) === "right" ? "right" : "left";
}

export function setDrawerSide(side: DrawerSide) {
  localStorage.setItem(STORAGE_KEY, side);
  window.dispatchEvent(new Event("drawer-side"));
}

export function useDrawerSide(): DrawerSide {
  return useSyncExternalStore(subscribe, getDrawerSide);
}
