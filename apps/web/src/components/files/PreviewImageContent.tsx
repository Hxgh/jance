import { useEffect, useState } from "react";

export function PreviewImageContent({ data, name, fallback }: { data: ArrayBuffer | string; name: string; fallback: React.ReactNode }) {
  const [src, setSrc] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  const [actual, setActual] = useState(false);
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([data], { type: typeof data === "string" ? "image/svg+xml" : "" }));
    setSrc(url);
    setInvalid(false);
    return () => URL.revokeObjectURL(url);
  }, [data]);
  if (invalid) return fallback;
  return <div className="scroll-view flex">
    {src && <img src={src} alt={name} onError={() => setInvalid(true)}
      className={actual ? "m-auto max-w-none cursor-zoom-out" : "m-auto max-h-full max-w-full cursor-zoom-in"}
      onClick={() => setActual(!actual)} />}
  </div>;
}
