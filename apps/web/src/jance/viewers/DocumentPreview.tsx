import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { inspectDocument, readDocument, type DocumentInfo, type Project } from "../core/bridge";
import { ExternalPreview } from "./ExternalPreview";
import { errorMessage, useMessages } from "../core/i18n";
import { matchShortcut } from "../core/shortcuts";
import type { Page } from "../core/tabs";
import { affects } from "../core/updates";

const PdfViewer = lazy(() => import("~/components/files/PdfViewer"));
const OpenXmlOfficeViewer = lazy(() => import("./OpenXmlOfficeViewer"));
type Props = { kind: "pdf" | "xlsx" | "docx" | "pptx"; project: Project; page: Page; current: boolean };

export default function DocumentPreview({ kind, project, page, current }: Props) {
  const t = useMessages();
  const { id, updates } = project;
  const { path, position } = page;
  const [info, setInfo] = useState<DocumentInfo>();
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    let version = 0;
    const check = async () => {
      const request = ++version;
      try {
        const result = await inspectDocument(id, path);
        if (version !== request) return;
        setInfo(old => old?.revision === result.revision ? old : result);
        setError(undefined);
      } catch (reason) {
        if (version === request) setError(reason);
      }
    };
    void check();
    const stop = updates.subscribe(batch => { if (affects(batch, path)) void check(); });
    return () => { version++; stop(); };
  }, [id, updates, path]);

  const read = useCallback((offset: number, length: number) =>
    readDocument(id, path, info!.revision, offset, length), [id, path, info]);
  const fail = useCallback(() => setError("documentError"), []);
  if (error) return <ExternalPreview project={project} path={path} message={errorMessage(t, error)} />;
  const loading = <div className="message">{t("loading")}</div>;
  if (!info) return loading;
  return <div className="reader document-reader" key={info.revision}>
    <Suspense fallback={loading}>
      {kind === "pdf"
        ? <PdfViewer size={info.size} read={read} position={position} current={current} onError={fail}
            t={t} matchReaderShortcut={event => matchShortcut(event, "reader")} />
        : <OpenXmlOfficeViewer kind={kind} size={info.size} read={read} current={current} onError={fail} />}
    </Suspense>
  </div>;
}
