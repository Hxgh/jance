import { lazy, useCallback, useEffect, useRef, useState } from "react";
import { useMessages } from "../core/i18n";
import { matchShortcut } from "../core/shortcuts";

const WordDocument = lazy(() => import("./office/WordDocument"));
const Spreadsheet = lazy(() => import("./office/Spreadsheet"));
const Presentation = lazy(() => import("./office/Presentation"));

export type OfficeHandle = {
  find?: () => void;
  larger?: () => void;
  smaller?: () => void;
  reset?: () => void;
  slideshow?: () => void;
};

export type OfficeProps = { bytes: Uint8Array; onError: () => void; onHandle: (handle: OfficeHandle | undefined) => void };

export default function OpenXmlOfficeViewer({ kind, size, read, current, onError }: {
  kind: "docx" | "xlsx" | "pptx";
  size: number;
  read: (offset: number, length: number) => Promise<ArrayBuffer>;
  current: boolean;
  onError: () => void;
}) {
  const t = useMessages();
  const [bytes, setBytes] = useState<Uint8Array>();
  const handleRef = useRef<OfficeHandle | undefined>(undefined);
  const onHandle = useCallback((next: OfficeHandle | undefined) => {
    handleRef.current = next;
  }, []);
  useEffect(() => {
    let active = true;
    handleRef.current = undefined;
    async function load() {
      const chunk = 4 * 1024 * 1024;
      if (size <= chunk) {
        const part = await read(0, size);
        if (active) setBytes(new Uint8Array(part));
        return;
      }
      const data = new Uint8Array(size);
      for (let offset = 0; offset < size; offset += chunk) {
        const part = await read(offset, Math.min(chunk, size - offset));
        if (!active) return;
        data.set(new Uint8Array(part), offset);
      }
      setBytes(data);
    }
    void load().catch(() => { if (active) onError(); });
    return () => { active = false; handleRef.current = undefined; };
  }, [size, read, onError]);

  useEffect(() => {
    if (!current) return;
    const run = (action: string) => {
      const api = handleRef.current;
      if (!api) return false;
      switch (action) {
        case "find": api.find?.(); return !!api.find;
        case "larger": api.larger?.(); return !!api.larger;
        case "smaller": api.smaller?.(); return !!api.smaller;
        case "reset": api.reset?.(); return !!api.reset;
        case "slideshow": api.slideshow?.(); return !!api.slideshow;
        default: return false;
      }
    };
    const onCommand = (event: Event) => { run((event as CustomEvent<string>).detail); };
    const onKeyDown = (event: KeyboardEvent) => {
      const action = matchShortcut(event, "reader");
      if (action && run(action)) event.preventDefault();
    };
    window.addEventListener("reader-command", onCommand);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("reader-command", onCommand);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [current]);

  if (!bytes) return <div className="message">{t("loading")}</div>;
  const Viewer = kind === "docx" ? WordDocument : kind === "pptx" ? Presentation : Spreadsheet;
  return <div className="office-view" data-type={kind}><Viewer bytes={bytes} onError={onError} onHandle={onHandle} /></div>;
}
