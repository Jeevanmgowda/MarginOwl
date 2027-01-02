/** The sentences of a Markdown text as they should be read aloud, without marks, sources and code. */
export function speakable(markdown: string): string[] {
  const text = markdown
    .replace(/```[\s\S]*?(```|$)/g, "\n")
    .replace(/\[P\d+\]/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, "")
    .replace(/[*_`|]+/g, " ")
    .replace(/\${1,2}/g, " ");
  // Short pieces, because some browsers stop in the middle of a long one.
  return text
    .split(/(?<=[.!?।])\s+|\n+/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter((part) => /[\p{L}\p{N}]/u.test(part));
}
