const compact = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * Find which text items on a PDF page make up a quote. The server and the browser extract text with different
 * libraries, so spacing, line breaks and punctuation are ignored. Returns an empty set when there is no match.
 */
export function matchQuote(items: readonly unknown[], quote: string): Set<number> {
  const found = new Set<number>();
  const target = compact(quote);
  if (target.length < 4) return found;

  let page = "";
  const spans: { index: number; start: number; end: number }[] = [];
  items.forEach((item, index) => {
    if (!item || typeof item !== "object" || !("str" in item) || typeof item.str !== "string") return;
    const text = compact(item.str);
    if (text) spans.push({ index, start: page.length, end: page.length + text.length });
    page += text;
  });

  // The opening of the quote still marks the right place when the rest differs.
  for (const part of [target, target.slice(0, 60)]) {
    const start = page.indexOf(part);
    if (start < 0) continue;
    const end = start + part.length;
    for (const span of spans) if (span.start < end && span.end > start) found.add(span.index);
    break;
  }
  return found;
}

export const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
