import { isValidElement, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { CodeBlock } from "./CodeBlock";

function isSafeUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  if (
    trimmed.startsWith("#") ||
    (trimmed.startsWith("/") && !trimmed.startsWith("//")) ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../")
  ) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed, "https://sayacode.local");
    if (["http:", "https:", "mailto:"].includes(parsed.protocol)) {
      return trimmed;
    }
    return "";
  } catch {
    return "";
  }
}

function extractText(node: ReactNode): string {
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return "";
}

export function MarkdownContent({ text, scopeKey }: { text: string; scopeKey?: string }) {
  let blockIndex = 0;

  const components: Components = {
    a({ href, children, ...props }) {
      const safeHref = typeof href === "string" ? isSafeUrl(href) : "";
      if (!safeHref) return <span>{children}</span>;
      const external = /^https?:\/\//i.test(safeHref);
      return (
        <a
          {...props}
          href={safeHref}
          target={external ? "_blank" : undefined}
          rel={external ? "noopener noreferrer" : undefined}
        >
          {children}
        </a>
      );
    },
    pre({ children }) {
      if (isValidElement<{ className?: string; children?: ReactNode }>(children)) {
        const className = children.props.className ?? "";
        const match = /language-([^\s]+)/.exec(className);
        const language = match?.[1] ?? null;
        const raw = extractText(children.props.children).replace(/\n$/, "");
        const key = scopeKey ? `${scopeKey}:code:${blockIndex}` : undefined;
        blockIndex += 1;
        return <CodeBlock code={raw} language={language} scopeKey={key} />;
      }
      return <pre>{children}</pre>;
    },
    table({ children, ...props }) {
      return (
        <div className="markdown-table-scroll">
          <table {...props}>{children}</table>
        </div>
      );
    },
  };

  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={isSafeUrl} components={components}>
      {text}
    </ReactMarkdown>
  );
}
