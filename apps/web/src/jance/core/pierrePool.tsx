import { useEffect, type ReactNode } from "react";
import { i18n } from "@pierre/diffs";
import { WorkerPoolContextProvider } from "@pierre/diffs/react";
import { DIFF_THEME_NAMES } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { pierreDiffsI18nConfig, useMessages } from "./i18n";

const poolOptions = {
  workerFactory: () =>
    new Worker(new URL("@pierre/diffs/worker/worker.js", import.meta.url), { type: "module" }),
  poolSize: 2,
  mainThreadMaxCharacters: 40_000,
};

const highlighterOptions = {
  theme: DIFF_THEME_NAMES,
  preferredHighlighter: PREFERRED_HIGHLIGHTER,
};

let lastLocale = "";

export function usePierreDiffsI18n() {
  const t = useMessages();
  const locale = t("name") === "简策" ? "zh-CN" : "en";
  useEffect(() => {
    if (lastLocale === locale) return;
    lastLocale = locale;
    i18n.set(pierreDiffsI18nConfig(t));
  }, [locale, t]);
}

export function PierrePool({ children }: { children: ReactNode }) {
  usePierreDiffsI18n();
  return <WorkerPoolContextProvider poolOptions={poolOptions} highlighterOptions={highlighterOptions}>
    {children}
  </WorkerPoolContextProvider>;
}
