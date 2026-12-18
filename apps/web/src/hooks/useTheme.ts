import { useLayoutEffect, useSyncExternalStore } from "react";
import { applyTheme, resolveTheme, watchSystemTheme, type ThemeMode } from "~/jance/kit/settings";

function subscribe(callback: () => void) {
  const stop = watchSystemTheme(callback);
  window.addEventListener("appearance", callback);
  window.addEventListener("storage", callback);
  return () => {
    stop();
    window.removeEventListener("appearance", callback);
    window.removeEventListener("storage", callback);
  };
}

export function appearance(): ThemeMode {
  const mode = localStorage.getItem("theme");
  return mode === "dark" || mode === "light" ? mode : "system";
}
export function setAppearance(choice: ThemeMode) {
  localStorage.setItem("theme", choice);
  window.dispatchEvent(new Event("appearance"));
}

export function useRenderedAppearance() {
  return useSyncExternalStore(subscribe, () => resolveTheme(appearance()));
}

export function useWindowTheme() {
  const mode = useSyncExternalStore(subscribe, appearance);
  const theme = useRenderedAppearance();
  useLayoutEffect(() => {
    applyTheme(mode);
    document.documentElement.style.colorScheme = theme;
  }, [theme, mode]);
  return mode;
}
