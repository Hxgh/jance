import { lazy, useEffect, useState } from "react";
import { useMessages } from "../core/i18n";

const WordDocument = lazy(() => import("./office/WordDocument"));
const Spreadsheet = lazy(() => import("./office/Spreadsheet"));
const Presentation = lazy(() => import("./office/Presentation"));

export type OfficeProps = { bytes: Uint8Array; onError: () => void };

export default function OpenXmlOfficeViewer({ kind, size, read, onError }: {
  kind: "docx" | "xlsx" | "pptx";
  size: number;
  read: (offset: number, length: number) => Promise<ArrayBuffer>;
  onError: () => void;
}) {
  const t = useMessages();
  const [bytes, setBytes] = useState<Uint8Array>();
  useEffect(() => {
    let active = true;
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
    return () => { active = false; };
  }, [size, read, onError]);
  if (!bytes) return <div className="message">{t("loading")}</div>;
  const Viewer = kind === "docx" ? WordDocument : kind === "pptx" ? Presentation : Spreadsheet;
  return <div className="office-view" data-type={kind}><Viewer bytes={bytes} onError={onError} /></div>;
}
