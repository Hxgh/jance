import { useMemo } from "react";
import { JSONTree } from "react-json-tree";
import { useRenderedAppearance } from "~/hooks/useTheme";

export default function JsonPreview({ text }: { text: string }) {
  const data = useMemo(() => JSON.parse(text), [text]);
  const dark = useRenderedAppearance() === "dark";
  return <div className="scroll-view json-view"><JSONTree data={data} invertTheme={!dark} collectionLimit={80}
    theme={{ base00: "transparent", tree: { backgroundColor: "transparent", margin: 0 } }} /></div>;
}
