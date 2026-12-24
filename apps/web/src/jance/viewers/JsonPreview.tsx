import { useMemo, useState } from "react";
import { ArrowDownAZ, ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { JSONTree } from "react-json-tree";
import { Tooltip } from "~/components/ui/tooltip";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { useMessages } from "../core/i18n";

export default function JsonPreview({ text }: { text: string }) {
  const t = useMessages();
  const data = useMemo(() => JSON.parse(text), [text]);
  const dark = useRenderedAppearance() === "dark";
  const [expandAll, setExpandAll] = useState(false);
  const [sortKeys, setSortKeys] = useState(false);
  const expandLabel = t(expandAll ? "collapseAll" : "expandAll");

  return <div className="json-stage">
    <div className="viewer-float-tools">
      <Tooltip label={expandLabel}>
        <button type="button" aria-label={expandLabel} aria-pressed={expandAll}
          onClick={() => setExpandAll(value => !value)}>
          {expandAll ? <ChevronsDownUp /> : <ChevronsUpDown />}
        </button>
      </Tooltip>
      <Tooltip label={t("sortKeys")}>
        <button type="button" aria-label={t("sortKeys")} aria-pressed={sortKeys}
          onClick={() => setSortKeys(value => !value)}>
          <ArrowDownAZ />
        </button>
      </Tooltip>
    </div>
    <div className="scroll-view json-view">
      <JSONTree
        key={String(expandAll)}
        data={data}
        invertTheme={!dark}
        collectionLimit={80}
        sortObjectKeys={sortKeys}
        shouldExpandNodeInitially={(_keyPath, _data, level) => expandAll || level < 2}
        theme={{ base00: "transparent", tree: { backgroundColor: "transparent", margin: 0 } }}
      />
    </div>
  </div>;
}
