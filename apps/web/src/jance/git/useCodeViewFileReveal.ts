import { useCallback, type RefObject } from "react";
import type { CodeViewHandle } from "@pierre/diffs/react";

/** Scrolls a multi-file CodeView to an item while tolerating virtualized items. */
export function useCodeViewFileReveal(ref: RefObject<CodeViewHandle<undefined, undefined> | null>) {
  return useCallback((id: string) => {
    const viewer = ref.current;
    if (!viewer) return false;
    try {
      viewer.scrollTo({ type: "item", id, align: "start", behavior: "instant" });
      return true;
    } catch {
      return false;
    }
  }, [ref]);
}

