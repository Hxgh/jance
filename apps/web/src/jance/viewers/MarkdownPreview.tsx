import { isValidElement, lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { getSharedHighlighter, type SupportedLanguages, type ThemedToken } from "@pierre/diffs";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { useDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { readFile, readImage, type Project } from "../core/bridge";
import { useMessages } from "../core/i18n";
import { isExternal } from "../core/tabs";
import { resolveMarkdownPath, safeDiagram, slugifyHeading } from "./filePreviewMode";

const MermaidViewer = lazy(() => import("~/components/files/MermaidViewer"));

function extractText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return extractText(node.props.children);
  return "";
}

function LocalMarkdownImage({ project, currentPath, src, alt }: {
  project?: Project; currentPath?: string; src?: string; alt?: string;
}) {
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const resolved = project && !project.file && currentPath && !isExternal(currentPath)
    ? resolveMarkdownPath(currentPath, src) : null;
  useEffect(() => {
    if (!resolved || !project) { setUrl(undefined); setFailed(false); return; }
    let active = true;
    let objectUrl: string | undefined;
    const load = /\.svg$/i.test(resolved)
      ? readFile(project.id, resolved).then(file => {
          if (file.plain || !file.text) throw new Error("read");
          return new Blob([file.text], { type: "image/svg+xml" });
        })
      : readImage(project.id, resolved).then(bytes => new Blob([bytes]));
    load.then(blob => {
      if (!active) return;
      objectUrl = URL.createObjectURL(blob);
      setFailed(false);
      setUrl(objectUrl);
    }, () => {
      if (active) { setUrl(undefined); setFailed(true); }
    });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [project, resolved]);
  if (!url || failed) return <span>{alt ?? ""}</span>;
  return <img src={url} alt={alt ?? ""} onError={() => setFailed(true)} />;
}

function HighlightedCodeBlock({ code, lang }: { code: string; lang: string }) {
  const appearance = useRenderedAppearance();
  const theme = useDiffThemeName(appearance);
  const [lines, setLines] = useState<ThemedToken[][]>();
  useEffect(() => {
    if (!lang || code.length > 100_000) { setLines(undefined); return; }
    let active = true;
    void getSharedHighlighter({
      themes: [theme],
      langs: [lang as SupportedLanguages],
      preferredHighlighter: PREFERRED_HIGHLIGHTER,
    }).then(highlighter => {
      if (!active) return;
      const result = highlighter.codeToTokens(code, { lang, theme });
      setLines(result.tokens);
    }, () => {
      if (active) setLines(undefined);
    });
    return () => { active = false; };
  }, [code, lang, theme]);
  if (!lines) return <pre><code>{code}</code></pre>;
  return <pre><code>{lines.map((line, i) => <span key={i}>
    {line.map((token, j) => <span key={j} style={token.color ? { color: token.color } : undefined}>{token.content}</span>)}
    {i + 1 < lines.length ? "\n" : ""}
  </span>)}</code></pre>;
}

export default function MarkdownPreview({ text, project, path, navigate }: {
  text: string; project?: Project; path?: string; navigate?: (path: string) => void;
}) {
  const t = useMessages();
  const articleRef = useRef<HTMLElement>(null);
  const zoomLabels = useMemo(() => ({ zoomIn: t("larger"), zoomOut: t("smaller"), reset: t("reset") }), [t]);
  const counts = new Map<string, number>();
  const headingId = (children: ReactNode) => {
    const base = slugifyHeading(extractText(children));
    if (!base) return undefined;
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    return seen === 0 ? base : `${base}-${seen}`;
  };
  const canNavigateWorkspace = !!(project && !project.file && path && !isExternal(path) && navigate);

  return <article ref={articleRef} className="markdown">
    <Markdown remarkPlugins={[remarkGfm]} skipHtml components={{
      h1: ({ children }) => <h1 id={headingId(children)}>{children}</h1>,
      h2: ({ children }) => <h2 id={headingId(children)}>{children}</h2>,
      h3: ({ children }) => <h3 id={headingId(children)}>{children}</h3>,
      h4: ({ children }) => <h4 id={headingId(children)}>{children}</h4>,
      h5: ({ children }) => <h5 id={headingId(children)}>{children}</h5>,
      h6: ({ children }) => <h6 id={headingId(children)}>{children}</h6>,
      // Viewing a document must never navigate the desktop WebView or fetch remote assets.
      a: ({ children, href }) => {
        if (href?.startsWith("#")) {
          const target = decodeURIComponent(href.slice(1)).toLowerCase();
          return <a href={href} onClick={event => {
            event.preventDefault();
            const heading = articleRef.current?.querySelector(`[id="${CSS.escape(target)}"]`);
            heading?.scrollIntoView({ behavior: "smooth", block: "start" });
          }}>{children}</a>;
        }
        const resolved = canNavigateWorkspace ? resolveMarkdownPath(path!, href) : null;
        if (resolved && navigate) {
          return <a href="#" title={resolved} onClick={event => {
            event.preventDefault();
            navigate(resolved);
          }}>{children}</a>;
        }
        return <a title={href}>{children}</a>;
      },
      img: ({ src, alt }) => <LocalMarkdownImage project={project} currentPath={path} src={src} alt={alt} />,
      pre: ({ children }) => {
        if (isValidElement<{ className?: string; children?: ReactNode }>(children)) {
          const match = /language-([^\s]+)/.exec(children.props.className ?? "");
          const lang = match?.[1]?.toLowerCase() ?? "";
          const raw = extractText(children.props.children).replace(/\n$/, "");
          if ((lang === "mermaid" || lang === "mmd") && safeDiagram(raw)) {
            return <Suspense fallback={<pre><code>{raw}</code></pre>}>
              <MermaidViewer key={raw} text={raw} allowed embedded zoom zoomLabels={zoomLabels}
                errorLabel={t("diagramError")} copySvgLabel={t("copySvg")} copiedLabel={t("completed")} />
            </Suspense>;
          }
          if (lang) return <HighlightedCodeBlock code={raw} lang={lang} />;
        }
        return <pre>{children}</pre>;
      },
    }}>{text}</Markdown>
  </article>;
}
