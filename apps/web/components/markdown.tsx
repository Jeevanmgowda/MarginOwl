import type { ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { Citation } from "../lib/api"; // relative, because the extension uses this file too
import { languageOf } from "../lib/format";

const CITE = "#cite-";

/** Strips Markdown link/image targets and definitions so URLs do not skew script detection while keeping labels. */
const readableText = (source: string) =>
  source
    .replace(/^ {0,3}\[[^\]]+\]:[ \t]*(?:<[^<>\n]*>|(?:https?:\/\/|mailto:|\/|#)\S+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*$/gim, " ")
    .replace(/(!?\[[^\]]*\])\([^)]*\)/g, "$1")
    .replace(/<https?:\/\/[^>]*>/gi, " ")
    .replace(/https?:\/\/\S+/gi, " ");

/**
 * Renders model output and student text. Raw HTML is never rendered. Links and images are reduced to text, because a
 * hostile document could otherwise make an answer load or point at an outside address.
 */
export function Markdown({
  children,
  citations = [],
  onCite,
  preserveCitations = false,
}: {
  children: string;
  citations?: Citation[];
  onCite?: (citation: Citation) => void;
  /** Keep literal `[P1]` markers when rendering student-authored notes. */
  preserveCitations?: boolean;
}) {
  const text = preserveCitations ? children : children.replace(/\[(P\d+)\](?!\()/g, (_, label: string) => `[${label}](${CITE}${label})`);
  return (
    <div className="reading" lang={languageOf(readableText(children))}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        urlTransform={(url) => (url.startsWith(CITE) ? url : defaultUrlTransform(url))}
        components={{
          a: ({ href, children: label }): ReactNode => {
            if (href === "#blank") {
              return <span role="img" aria-label="blank" className="mx-0.5 inline-block w-16 border-b-2 border-strong" />;
            }
            const cited = href?.startsWith(CITE) && citations.find((c) => c.label === href.slice(CITE.length));
            if (!cited) return href?.startsWith(CITE) ? null : <span>{label}</span>;
            return (
              <button
                type="button"
                onClick={() => onCite?.(cited)}
                aria-label={`p. ${cited.page_number}, open in ${cited.resource_title}`}
                className="mx-0.5 rounded border border-rule px-1.5 py-0.5 align-baseline font-sans text-xs font-medium text-accent hover:bg-sunken"
              >
                p. {cited.page_number}
              </button>
            );
          },
          img: ({ alt }) => <span>{alt}</span>,
          table: ({ children: rows }) => (
            <div className="table-scroll" tabIndex={0} role="group" aria-label="Table">
              <table>{rows}</table>
            </div>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
