import { useMessages } from "../../core/i18n";
import zhCN from "@betteroffice/xlsx-i18n/zh-CN";
import { XlsxEditor, type XlsxAsyncEditorApi } from "@betteroffice/xlsx-react";
import type { OfficeProps } from "../OpenXmlOfficeViewer";

const refuseSave = () => false;
const clampZoom = (value: number) => Math.max(0.5, Math.min(3, Math.round(value * 100) / 100));

export default function Spreadsheet({ bytes, onError, onHandle }: OfficeProps) {
  const chinese = useMessages()("name") === "简策";
  const handleReady = (api: XlsxAsyncEditorApi) => {
    const step = (delta: number) => {
      const current = api.commands.getState("zoom").value ?? 1;
      void api.commands.execute("zoom", { scale: clampZoom(current + delta) });
    };
    onHandle({
      find: () => void api.commands.execute("findReplace", null),
      larger: () => step(0.15),
      smaller: () => step(-0.15),
      reset: () => void api.commands.execute("zoom", { scale: 1 }),
    });
    return () => onHandle(undefined);
  };
  return <XlsxEditor file={bytes} i18n={chinese ? zhCN : undefined} remoteFonts="off"
    readOnly showToolbar={false} showSheetHeaders downloadOnSave={false}
    onReady={handleReady} onSaveRequest={refuseSave} onError={onError} />;
}
