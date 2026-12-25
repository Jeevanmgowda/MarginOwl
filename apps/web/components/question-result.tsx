"use client";

import Link from "next/link";
import { useState } from "react";
import type { Result } from "@/lib/api";
import { CardDialog, type CardDraft } from "./card-dialog";
import { Markdown } from "./markdown";
import { Reason } from "./reason";
import { SourceLink } from "./source-link";
import { Button } from "./ui";

/** An answered question with the right answer, the reason and the source. */
export function QuestionResult({
  result: r,
  label,
  note,
  subjectId,
  source,
  attemptId,
}: {
  result: Result;
  label: string;
  note?: string;
  subjectId: string;
  source: { id: string | null; title: string };
  attemptId?: string; // left out for a retake, which counts for nothing
}) {
  const [draft, setDraft] = useState<CardDraft | null>(null);
  const [saved, setSaved] = useState(false);
  return (
    <article aria-label={label} className="border-l-2 border-rule pl-4">
      <p className="mb-2 text-sm text-muted">
        <strong className="font-semibold text-text">
          {r.correct ? "Correct" : r.choice === null ? "Not answered" : "Wrong"}
        </strong>
        {note && ` · ${note}`}
      </p>
      <Markdown>{r.prompt}</Markdown>
      {!r.correct && r.choice !== null && (
        <div className="mt-3">
          <p className="text-sm text-muted">You chose</p>
          <Markdown>{r.options[r.choice] ?? ""}</Markdown>
        </div>
      )}
      <div className="mt-3">
        <p className="text-sm text-muted">Correct answer</p>
        <Markdown>{r.options[r.correct_option ?? -1] ?? ""}</Markdown>
      </div>
      {r.explanation && (
        <div className="mt-3">
          <p className="text-sm text-muted">Why</p>
          <Markdown>{r.explanation}</Markdown>
        </div>
      )}
      <SourceLink resourceId={source.id} title={source.title} page={r.source_page} quote={r.source_quote} />
      {r.misconception_id && (
        <div className="mt-4 rounded-md bg-sunken p-3">
          <p className="text-sm text-muted">You may be thinking</p>
          <Markdown>{r.belief}</Markdown>
          <Link
            href={`/progress/mixups/${r.misconception_id}`}
            className="mt-1 inline-block py-1 text-sm text-primary underline underline-offset-4"
          >
            Check this possible mix-up
          </Link>
        </div>
      )}
      {attemptId && !r.correct && r.choice !== null && r.concept_id && <Reason attemptId={attemptId} questionId={r.id} hasIdea={!!r.misconception_id} />}
      {!r.correct && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button
            onClick={() =>
              setDraft({
                subject_id: subjectId,
                kind: "multiple_choice",
                front: r.prompt,
                back: r.options[r.correct_option ?? -1] ?? "",
                choices: r.options.filter((_, n) => n !== r.correct_option),
                source: source.id
                  ? { resource_id: source.id, title: source.title, page: r.source_page, quote: r.source_quote }
                  : undefined,
              })
            }
          >
            Make a flashcard
          </Button>
          <span role="status" className="text-sm">
            {saved && "Flashcard saved. It is due for review now."}
          </span>
        </div>
      )}
      <CardDialog draft={draft} onClose={() => setDraft(null)} onSaved={() => setSaved(true)} />
    </article>
  );
}
