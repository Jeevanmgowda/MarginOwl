"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { MakeQuiz } from "@/components/make-quiz";
import { Markdown } from "@/components/markdown";
import { MIXUP_STATUS } from "@/components/mixup-list";
import { QuestionResult } from "@/components/question-result";
import { Button, ErrorNotice, Field, LinkButton, Margin, Skeleton } from "@/components/ui";
import { api, ApiError, unwrap, type Mixup } from "@/lib/api";
import { isOpen, dateTime, plural } from "@/lib/format";
import { followUp, mixupQuery, mixupsQuery } from "@/lib/queries";
import { useTitle } from "@/lib/use-title";

const KINDS = {
  first: "first try",
  delayed: "first try, after a day or more",
  repeat: "seen before, not counted",
  skipped: "not counted",
};

function explain(m: Mixup) {
  const chosen = `You chose an answer that fits this idea in ${plural(m.chosen, "question")}.`;
  if (m.status === "suspected") return `${chosen} One answer can be a slip, so this is only a possibility.`;
  if (m.status === "verified") return `${chosen} Since then you passed ${plural(m.passed, "check")}, one of them after a day or more.`;
  return m.status === "practicing" ? `${chosen} Since then you passed ${plural(m.passed, "check")}.` : chosen;
}

export default function MixupPage() {
  const { id } = useParams<{ id: string }>();
  const { data, error, refetch } = useQuery(mixupQuery(id));
  useTitle(data ? `Mix-up: ${data.misconception.concept}` : "Mix-up");
  const dismiss = useMutation({
    mutationFn: (dismissed: boolean) =>
      unwrap(
        api.PUT("/api/v1/learning/misconceptions/{misconception_id}", {
          params: { path: { misconception_id: id } },
          body: { dismissed },
        }),
      ),
  });

  const { data: all } = useQuery(mixupsQuery);
  const join = useMutation({
    meta: { quiet: true },
    mutationFn: (into: string) =>
      unwrap(
        api.POST("/api/v1/learning/misconceptions/{misconception_id}/join", {
          params: { path: { misconception_id: id } },
          body: { into },
        }),
      ),
    // A full page load, because this mix-up no longer exists.
    onSuccess: (_, into) => window.location.assign(`/progress/mixups/${into}`),
  });

  // Its last answer was just marked as a slip or as another idea.
  if (error instanceof ApiError && error.status === 404) {
    return (
      <div className="border-l-2 border-rule pl-5">
        <h1 className="font-serif text-3xl font-semibold">Nothing points to this mix-up any more</h1>
        <p className="mt-2 mb-5 text-muted">None of your answers fits this idea now, so it was removed.</p>
        <LinkButton href="/progress" variant="primary">
          Back to progress
        </LinkButton>
      </div>
    );
  }
  if (error) return <ErrorNotice onRetry={() => void refetch()}>{error.message}</ErrorNotice>;
  if (!data) return <Skeleton label="Loading mix-up" />;
  const { misconception: m, evidence } = data;
  const similar = all?.filter((x) => x.concept_id === m.concept_id && x.id !== m.id) ?? [];
  const waiting = new Date(m.delayed_from) > new Date();
  const answers = (
    <ul className="divide-y divide-border">
      {evidence.map((e) => (
        <li key={`${e.attempt_id} ${e.result.id}`} className="py-6">
          <QuestionResult
            result={e.result}
            label={`Answer from ${dateTime(e.submitted_at)}`}
            note={`${dateTime(e.submitted_at)} · ${KINDS[e.kind]}`}
            subjectId={m.subject_id}
            attemptId={e.kind === "repeat" ? undefined : e.attempt_id}
            source={{ id: e.source_resource_id, title: e.source_title }}
          />
        </li>
      ))}
    </ul>
  );

  return (
    <div className="space-y-10">
      <div>
        <Link href="/progress" className="inline-block py-1 text-sm text-primary underline underline-offset-4">
          Progress
        </Link>
        <h1 className="font-serif text-3xl font-semibold break-words">
          {isOpen(m) ? "Possible mix-up" : "Mix-up"}: {m.concept}
        </h1>
      </div>

      <Margin note={MIXUP_STATUS[m.status]}>
        <h2 className="font-semibold">{m.status === "verified" ? "You may have been thinking" : "You may be thinking"}</h2>
        <Markdown>{m.belief}</Markdown>
        <p className="mt-3 max-w-prose text-muted">{explain(m)}</p>
        <p className="mt-1 max-w-prose text-sm text-muted">
          This idea was written automatically with the question. Only you know what you were thinking.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {m.status === "dismissed" ? (
            <Button busy={dismiss.isPending} onClick={() => dismiss.mutate(false)}>
              Undo
            </Button>
          ) : (
            m.status !== "verified" && (
              <Button busy={dismiss.isPending} onClick={() => dismiss.mutate(true)}>
                I was not thinking this
              </Button>
            )
          )}
          <span role="status" className="text-sm">
            {m.status === "dismissed" && "Dismissed. MarginOwl will not ask you to check it."}
          </span>
        </div>
        {dismiss.error && <ErrorNotice>{dismiss.error.message}</ErrorNotice>}
      </Margin>

      {isOpen(m) && (
        <Margin note="Check">
          <h2 className="font-semibold tabular-nums">
            {Math.min(m.passed, m.checks)} of {m.checks} checks passed
          </h2>
          <p className="mt-1 max-w-prose text-muted">
            A check is a short quiz with new questions. This is cleared up after {m.checks} passed checks on separate
            occasions, one of them at least a day after you last saw the answers.
          </p>
          <p className="mt-1 max-w-prose text-sm text-muted">
            {waiting
              ? `You saw answers on this recently. A check counts as the later one from ${dateTime(m.delayed_from)}.`
              : "It has been more than a day, so a check now counts as the later one."}
          </p>
          <div className="mt-4">
            {m.source_resource_id ? (
              <MakeQuiz
                request={() => followUp(m.id)}
                label="Check with new questions"
                notCovered="The page behind this has no text to write questions from."
              />
            ) : (
              <p className="text-sm text-muted">The document was deleted, so no new questions can be written from it.</p>
            )}
          </div>
        </Margin>
      )}

      {!!similar.length && (
        <Margin note="Same idea?">
          <h2 className="font-semibold">Join with another mix-up</h2>
          <p className="mt-1 max-w-prose text-sm text-muted">
            If two of them say the same in other words, their answers belong together. This cannot be undone.
          </p>
          <form
            className="mt-3 flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              join.mutate(String(new FormData(e.currentTarget).get("into")));
            }}
          >
            <Field label="The one to keep">
              <select name="into" className="control sm:w-80">
                {similar.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.belief}
                  </option>
                ))}
              </select>
            </Field>
            <Button type="submit" busy={join.isPending || join.isSuccess}>
              Join them
            </Button>
          </form>
          {join.error && <ErrorNotice>{join.error.message}</ErrorNotice>}
        </Margin>
      )}

      <Margin note={plural(evidence.length, "answer")}>
        <h2 className="font-semibold">Your answers and the explanations</h2>
        {isOpen(m) && !waiting && m.source_resource_id ? (
          <details className="mt-1">
            <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">
              Show them. The check says more if you do it first.
            </summary>
            {answers}
          </details>
        ) : (
          answers
        )}
      </Margin>
    </div>
  );
}
