"use client";

import { useState } from "react";
import type { Result } from "@/lib/api";
import { CardDialog, type CardDraft } from "./card-dialog";
import { Markdown } from "./markdown";
import { SourceLink } from "./source-link";
import { Button } from "./ui";

/** A written answer next to a good one, with the points it had to make and what AI thinks of each. */
export function WrittenResult({
  result: r,
  label,
  subjectId,
  source,
}: {
  result: Result;
  label: string;
  subjectId: string;
  source: { id: string | null; title: string };
}) {
  const [draft, setDraft] = useState<CardDraft | null>(null);
  const [saved, setSaved] = useState(false);
  return (
    <article aria-label={label} className="border-l-2 border-rule pl-4">
      <p className="mb-2 text-sm text-muted">{r.concept}</p>
      <Markdown>{r.prompt}</Markdown>
      <div className="mt-3">
        <p className="text-sm text-muted">Your answer</p>
        {r.text ? <p className="break-words whitespace-pre-line">{r.text}</p> : <p>Not answered</p>}
      </div>
      {r.feedback && (
        <div className="mt-3">
          <p className="text-sm text-muted">Feedback from AI</p>
          <Markdown>{r.feedback}</Markdown>
        </div>
      )}
      <div className="mt-3">
        <p className="text-sm text-muted">A complete answer</p>
        <ul className="mt-1 space-y-2">
          {r.points.map((p, i) => (
            <li key={i}>
              {p.met !== null && <strong className="text-sm font-semibold">{p.met ? "There: " : "Missing: "}</strong>}
              <span className="break-words">{p.text}</span>
              {p.comment && <span className="block text-sm break-words text-muted">{p.comment}</span>}
            </li>
          ))}
        </ul>
      </div>
      <details className="mt-2">
        <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">Show a good answer</summary>
        <Markdown>{r.answer}</Markdown>
      </details>
      <SourceLink resourceId={source.id} title={source.title} page={r.source_page} quote={r.source_quote} />
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button
          onClick={() =>
            setDraft({
              subject_id: subjectId,
              kind: "explanation",
              front: r.prompt,
              back: r.answer,
              source: source.id ? { resource_id: source.id, title: source.title, page: r.source_page, quote: r.source_quote } : undefined,
            })
          }
        >
          Make a flashcard
        </Button>
        <span role="status" className="text-sm">
          {saved && "Flashcard saved. It is due for review now."}
        </span>
      </div>
      <CardDialog draft={draft} onClose={() => setDraft(null)} onSaved={() => setSaved(true)} />
    </article>
  );
}
