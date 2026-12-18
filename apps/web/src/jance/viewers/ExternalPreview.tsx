import { canOpen, fileAction, type Project } from "../core/bridge";
import { useMessages } from "../core/i18n";

export function ExternalPreview({ project, path, message }: { project: Project; path: string; message?: string }) {
  const t = useMessages();
  return <div className="message">
    {message ?? t("unsupported")}
    {canOpen(project, path) && <button className="open-folder"
      onClick={() => void fileAction(project, path, "open")}>{t("external")}</button>}
  </div>;
}
