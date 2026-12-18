import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

export default function MarkdownPreview({ text }: { text: string }) {
  return <article className="markdown">
    <Markdown remarkPlugins={[remarkGfm]} skipHtml components={{
      // Viewing a document must never navigate the desktop WebView or fetch remote assets.
      a: ({ children, href }) => <a title={href}>{children}</a>,
      img: ({ alt }) => <span>{alt}</span>,
    }}>{text}</Markdown>
  </article>;
}
