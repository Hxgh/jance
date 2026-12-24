import { useMessages } from "../../core/i18n";
import zhCN from "@betteroffice/pptx-i18n/zh-CN";
import { PptxEditor, type PptxAsyncEditorApi } from "@betteroffice/pptx-react";
import { resolveMetricCompatFace } from "@betteroffice/fonts";
import type { OfficeProps } from "../OpenXmlOfficeViewer";

const fonts = [{ face: resolveMetricCompatFace("Arial", false, false)! }];
const refuseSave = () => false;
const clampZoom = (value: number) => Math.max(0.5, Math.min(3, Math.round(value * 100) / 100));

export default function Presentation({ bytes, onError, onHandle }: OfficeProps) {
  const chinese = useMessages()("name") === "简策";
  const handleReady = (api: PptxAsyncEditorApi) => {
    const step = (delta: number) => {
      const current = api.commands.getState("zoom").value;
      const base = typeof current === "number" ? current : 1;
      void api.commands.execute("zoom", { scale: clampZoom(base + delta) });
    };
    onHandle({
      larger: () => step(0.15),
      smaller: () => step(-0.15),
      reset: () => void api.commands.execute("zoom", { scale: "fit" }),
      slideshow: () => void api.commands.execute("slideshow", null),
    });
    return () => onHandle(undefined);
  };
  return <PptxEditor file={bytes} fonts={fonts} i18n={chinese ? zhCN : undefined}
    readOnly showToolbar={false} downloadOnSave={false}
    onReady={handleReady} onSaveRequest={refuseSave} onError={onError} />;
}
