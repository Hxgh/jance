import { useMessages } from "../../core/i18n";
import zhCN from "@betteroffice/docx-i18n/zh-CN";
import { DocxEditor } from "@betteroffice/docx-react";
import "@betteroffice/docx-react/styles.css";
import type { OfficeProps } from "../OpenXmlOfficeViewer";

export default function WordDocument({ bytes, onError }: OfficeProps) {
  const chinese = useMessages()("name") === "简策";
  return <DocxEditor documentBuffer={bytes} i18n={chinese ? zhCN : undefined} readOnly mode="viewing" showToolbar={false}
    showRuler={false} downloadOnSave={false} memoryBudget={{ workerLimitBytes: 384 * 1024 * 1024 }}
    onError={(_, info) => { if (!info?.recoverable) onError(); }} />;
}
