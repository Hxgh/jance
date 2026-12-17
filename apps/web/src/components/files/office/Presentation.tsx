import { useMessages } from "~/jance/i18n";
import zhCN from "@betteroffice/pptx-i18n/zh-CN";
import { PptxEditor } from "@betteroffice/pptx-react";
import { resolveMetricCompatFace } from "@betteroffice/fonts";
import type { OfficeProps } from "../OpenXmlOfficeViewer";

const fonts = [{ face: resolveMetricCompatFace("Arial", false, false)! }];
export default function Presentation({ bytes, onError }: OfficeProps) {
  const chinese = useMessages()("name") === "简策";
  return <PptxEditor file={bytes} fonts={fonts} i18n={chinese ? zhCN : undefined} readOnly showToolbar={false} downloadOnSave={false}
    onSaveRequest={() => false} onError={onError} />;
}
