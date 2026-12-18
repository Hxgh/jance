import { useMessages } from "../../core/i18n";
import zhCN from "@betteroffice/xlsx-i18n/zh-CN";
import { XlsxEditor } from "@betteroffice/xlsx-react";
import type { OfficeProps } from "../OpenXmlOfficeViewer";

const refuseSave = () => false;
export default function Spreadsheet({ bytes, onError }: OfficeProps) {
  const chinese = useMessages()("name") === "简策";
  return <XlsxEditor file={bytes} i18n={chinese ? zhCN : undefined} readOnly showToolbar={false} downloadOnSave={false}
    onSaveRequest={refuseSave} onError={onError} />;
}
