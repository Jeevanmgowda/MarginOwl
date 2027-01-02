"use client";

import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api, unwrap, type AppConfig, type Me, type Resource } from "@/lib/api";
import { CardDialog, type CardDraft } from "./card-dialog";
import { Markdown } from "./markdown";
import { SourceLink } from "./source-link";
import { Button, ErrorNotice, Field } from "./ui";

const MAX_STEPS = 6000;
const MAX_CARD_BACK = 8000;
const PIECES = [
  ["Fraction", "\\frac{a}{b}"],
  ["Power", "x^{2}"],
  ["Index", "x_{1}"],
  ["Root", "\\sqrt{x}"],
  ["Integral", "\\int_{a}^{b} x \\, dx"],
  ["Sum", "\\sum_{i=1}^{n} i"],
  ["Derivative", "\\frac{d}{dx}"],
  ["Greater or equal", "\\geq"],
] as const;

/** One line is one step. */
const asMaths = (steps: string) =>
  steps
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => (line.includes("$") ? line : `$$\n${line}\n$$`))
    .join("\n\n");

export function Formula({ docs, ai, language }: { docs: Resource[]; ai: AppConfig["ai"]; language: Me["language"] }) {
  const [goal, setGoal] = useState("");
  const [steps, setSteps] = useState("");
  const [limitMessage, setLimitMessage] = useState("");
  const [card, setCard] = useState<CardDraft | null>(null);
  const [source, setSource] = useState(docs[0]!.id);
  const field = useRef<HTMLTextAreaElement>(null);
  const doc = docs.find((d) => d.id === source)!;
  const check = useMutation({
    meta: { quiet: true },
    mutationFn: (input: { topic: string; explanation: string; source: string; language: Me["language"] }) =>
      unwrap(
        api.POST("/api/v1/study/guide", {
          body: {
            mode: "derive",
            topic: input.topic,
            explanation: input.explanation,
            resources: [input.source],
            language: input.language,
          },
        }),
      ),
  });
  const matchesInput =
    check.variables !== undefined &&
    check.variables.topic === goal &&
    check.variables.explanation === steps &&
    check.variables.source === source &&
    check.variables.language === language;
  const insert = (piece: string) => {
    const { selectionStart: from, selectionEnd: to } = field.current!;
    const next = steps.slice(0, from) + piece + steps.slice(to);
    if (next.length > MAX_STEPS) {
      setLimitMessage(`Your steps can be at most ${MAX_STEPS.toLocaleString()} characters.`);
      field.current?.focus();
      return;
    }
    setLimitMessage("");
    setSteps(next);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(from + piece.length, from + piece.length);
    });
  };
  return (
    <div className="space-y-5">
      <p className="max-w-prose text-muted">
        Write each step on its own line, in LaTeX. The preview updates as you type. {ai !== "none" && "A hint uses one AI answer and does not give the result away."}
      </p>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          check.mutate({ topic: goal, explanation: steps, source, language });
        }}
      >
        <div className="grid gap-4 lg:grid-cols-2">
        <Field label="What you want to derive">
          <input value={goal} onChange={(e) => setGoal(e.target.value)} required maxLength={120} className="control" />
        </Field>
        <Field label="Source document">
          <select value={source} onChange={(e) => setSource(e.target.value)} className="control">
            {docs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
        </Field>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
        <div className="min-w-0">
          <Field label="Your steps">
            <textarea
              ref={field}
              value={steps}
              onChange={(e) => {
                setLimitMessage("");
                setSteps(e.target.value);
              }}
              required
              rows={6}
              maxLength={MAX_STEPS}
              className="control font-mono"
            />
          </Field>
          <div role="group" aria-label="Insert" className="mt-2 flex flex-wrap gap-1 rounded-md border border-border bg-surface p-1">
            {PIECES.map(([name, piece]) => (
              <Button key={name} variant="ghost" className="px-3!" onClick={() => insert(piece)}>
                {name}
              </Button>
            ))}
          </div>
          {limitMessage && (
            <p role="status" className="mt-1.5 text-sm text-muted">
              {limitMessage}
            </p>
          )}
        </div>
        <section aria-label="Preview" className="min-w-0">
          <h2 className="mb-1.5 text-sm font-medium">Preview</h2>
          <div className="min-h-24 overflow-x-auto rounded-r-md border-l-2 border-rule bg-surface p-4 lg:min-h-40">
            {steps.trim() ? <Markdown>{asMaths(steps)}</Markdown> : (
              <p className="text-sm text-muted">Enter your first step to see the formula here.</p>
            )}
          </div>
        </section>
        </div>
        <div className="flex flex-wrap gap-2">
          {ai !== "none" && (
            <Button type="submit" variant="primary" busy={check.isPending}>
              Check and give a hint
            </Button>
          )}
          <Button
            disabled={!goal.trim() || !steps.trim()}
            onClick={() => {
              const back = asMaths(steps);
              if (back.length > MAX_CARD_BACK) {
                setLimitMessage(
                  `This derivation is ${back.length.toLocaleString()} characters when formatted, over the ${MAX_CARD_BACK.toLocaleString()}-character flashcard limit. Shorten it to save as a card.`,
                );
                return;
              }
              setLimitMessage("");
              setCard({ subject_id: doc.subject_id, kind: "formula", front: goal, back });
            }}
          >
            Save as flashcard
          </Button>
        </div>
      </form>
      {check.error && matchesInput && <ErrorNotice>{check.error.message}</ErrorNotice>}
      {check.data && matchesInput && (
        <section aria-live="polite" className="space-y-4">
          {check.data.feedback.check ? (
            <>
              <h2 className="font-serif text-2xl">AI feedback · ungraded</h2>
              <h3 className="font-semibold">Your steps</h3>
              <Markdown>{check.data.feedback.check}</Markdown>
              <h3 className="font-semibold">Hint for the next step</h3>
              <Markdown>{check.data.feedback.next ?? ""}</Markdown>
              {check.data.sources.map((p) => (
                <SourceLink key={p.label} resourceId={p.resource_id} title={p.resource_title} page={p.page_number} quote={p.quote} />
              ))}
            </>
          ) : (
            <p>This document has nothing about that. Name it as the document does, or choose another document.</p>
          )}
        </section>
      )}
      <CardDialog draft={card} onClose={() => setCard(null)} />
    </div>
  );
}
