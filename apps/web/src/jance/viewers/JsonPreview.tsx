import { JSONTree } from "react-json-tree";
import { useRenderedAppearance } from "~/hooks/useTheme";

export default function JsonPreview({ data, expandAll, sortKeys }: {
  data: unknown; expandAll?: boolean; sortKeys: boolean;
}) {
  const dark = useRenderedAppearance() === "dark";
  return <div className="scroll-view json-view">
    <JSONTree
      key={String(expandAll)}
      data={data}
      invertTheme={!dark}
      collectionLimit={80}
      sortObjectKeys={sortKeys}
      shouldExpandNodeInitially={(_keyPath, _data, level) => expandAll ?? level < 2}
      theme={{ base00: "transparent", tree: { backgroundColor: "transparent", margin: 0 } }}
    />
  </div>;
}
