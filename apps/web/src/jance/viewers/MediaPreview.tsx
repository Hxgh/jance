import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { audioMimeTypeFromExtension } from "../../../../../packages/shared/src/mediaPreview.ts";
import { closeMedia, openMedia, type MediaSource, type Project } from "../core/bridge";
import { useMessages } from "../core/i18n";
import { affects } from "../core/updates";
import { type Page } from "../core/tabs";
import { ExternalPreview } from "./ExternalPreview";

// Adapted from T3's browserCanPlayAudio and detached audio/video cleanup.
// The WebView owns decoding and the playback controls.
function browserCanPlayAudio(name: string) {
  const type = audioMimeTypeFromExtension(name.slice(name.lastIndexOf(".")));
  return type === null || document.createElement("audio").canPlayType(type) !== "";
}

function releasePlayer(element: HTMLMediaElement | null) {
  if (!element) return;
  return () => {
    queueMicrotask(() => {
      if (element.isConnected) return;
      element.pause();
      element.removeAttribute("src");
      element.load();
    });
  };
}

type Props = { project: Project; page: Page; kind: "audio" | "video" };
export default function MediaPreview({ project, page, kind }: Props) {
  const t = useMessages();
  const { id, updates } = project;
  const { path } = page;
  const [source, setSource] = useState<MediaSource>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (kind === "audio" && !browserCanPlayAudio(path)) {
      setFailed(true);
      return;
    }
    let active: MediaSource | undefined;
    let version = 0;
    const release = (item: MediaSource) => void closeMedia(id, item.token).catch(() => {});
    async function refresh() {
      const request = ++version;
      try {
        const next = await openMedia(id, path);
        if (request !== version || next.revision === active?.revision) {
          release(next);
          return;
        }
        if (active) release(active);
        active = next;
        setFailed(false);
        setSource(next);
      } catch {
        if (request !== version) return;
        if (active) release(active);
        active = undefined;
        setFailed(true);
      }
    }
    void refresh();
    const stop = updates.subscribe(batch => { if (affects(batch, path)) void refresh(); });
    return () => {
      version++;
      stop();
      if (active) release(active);
    };
  }, [id, updates, path, kind]);

  if (failed) return <ExternalPreview project={project} path={path} message={t("mediaError")} />;
  if (!source) return <div className="message">{t("loading")}</div>;
  const src = convertFileSrc(source.token, "jance-media");
  const props = { controls:true, preload:"metadata", src, "aria-label":path, onError:() => setFailed(true) } as const;
  return <div className="flex min-h-0 flex-1 items-center justify-center">
    {kind === "audio" ?
      <audio key={src} ref={releasePlayer} {...props} className="mx-4 w-full max-w-xl" /> :
      <video key={src} ref={releasePlayer} {...props} playsInline className="max-h-full max-w-full" />}
  </div>;
}
