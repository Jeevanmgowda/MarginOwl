import type { Card } from "./api";

export const KINDS: Record<Card["kind"], { label: string; hint?: string }> = {
  basic: { label: "Question and answer" },
  reverse: { label: "Name the term", hint: "Write the definition as the question and the term as the answer." },
  cloze: { label: "Fill in the blank", hint: "Put [[double square brackets]] around each word to hide." },
  multiple_choice: { label: "Multiple choice" },
  formula: { label: "Formula", hint: "Write maths between $ signs, such as $E = mc^2$." },
  code: { label: "Code", hint: "Put code between lines of three backticks (```)." },
  comparison: { label: "Compare" },
  application: { label: "Apply it", hint: "Describe a situation that needs the idea." },
  explanation: { label: "Explain in your own words" },
  image: { label: "Picture" },
};

const BLANK = /\[\[([^[\]]*[^[\]\s][^[\]]*)\]\]/g;

/** Markdown for a fill-in-the-blank card. The #blank link is drawn as a gap by the Markdown component. */
export const hideBlanks = (front: string) => front.replace(BLANK, "[blank](#blank)");
export const fillBlanks = (front: string) => front.replace(BLANK, (_, word: string) => `**${word.trim()}**`);
export const plainFront = (card: Pick<Card, "kind" | "front">) =>
  card.kind === "cloze" ? card.front.replace(BLANK, "$1") : card.front;

export function shuffle<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
