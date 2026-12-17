import { useSyncExternalStore } from "react";

const media = matchMedia("(prefers-color-scheme: dark)");
function subscribe(callback: () => void) {
  media.addEventListener("change", callback);
  window.addEventListener("appearance", callback);
  window.addEventListener("storage", callback);
  return () => {
    media.removeEventListener("change", callback);
    window.removeEventListener("appearance", callback);
    window.removeEventListener("storage", callback);
  };
}

export const appearance = () => localStorage.getItem("theme") || "system";
export function setAppearance(choice: "system" | "dark" | "light") {
  localStorage.setItem("theme", choice);
  window.dispatchEvent(new Event("appearance"));
}

export function useRenderedAppearance() {
  return useSyncExternalStore(subscribe, () => (appearance() === "system" ? media.matches : appearance() === "dark") ? "dark" as const : "light" as const);
}
