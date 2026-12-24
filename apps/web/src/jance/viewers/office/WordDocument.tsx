import { useMessages } from "../../core/i18n";
import { useRenderedAppearance } from "~/hooks/useTheme";
import zhCN from "@betteroffice/docx-i18n/zh-CN";
import { DocxEditor, type DocxEditorRef } from "@betteroffice/docx-react";
import "@betteroffice/docx-react/styles.css";
import type { OfficeProps } from "../OpenXmlOfficeViewer";

const clampZoom = (value: number) => Math.max(0.5, Math.min(3, Math.round(value * 100) / 100));

export default function WordDocument({ bytes, onError, onHandle }: OfficeProps) {
  const chinese = useMessages()("name") === "简策";
  const theme = useRenderedAppearance();
  const handleReady = (api: DocxEditorRef) => {
    const step = (delta: number) => {
      const current = api.commands.getState("zoom").value ?? 1;
      void api.commands.execute("zoom", { scale: clampZoom(current + delta) });
    };
    onHandle({
      find: () => void api.commands.execute("find", null),
      larger: () => step(0.15),
      smaller: () => step(-0.15),
      reset: () => void api.commands.execute("zoom", { scale: 1 }),
    });
  };
  return <DocxEditor documentBuffer={bytes} i18n={chinese ? zhCN : undefined} colorMode={theme}
    readOnly mode="viewing" showToolbar={false} showRuler={false} showOutlineButton previewFirstPage
    downloadOnSave={false} memoryBudget={{ workerLimitBytes: 384 * 1024 * 1024 }}
    onReady={handleReady}
    onError={(_, info) => { if (!info?.recoverable) onError(); }} />;
}
