"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { Markdown } from "@/components/markdown";
import { Button, ErrorNotice, Margin, Skeleton } from "@/components/ui";
import { api, unwrap } from "@/lib/api";
import { percent, plural } from "@/lib/format";
import { conceptQuery, configQuery, usageQuery } from "@/lib/queries";

const KINDS = {
  first: "First try",
  delayed: "First try, after a day or more",
  repeat: "Seen before, not counted",
  skipped: "Left blank, not counted",
};
const when = (time: string) => new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export default function ConceptPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { data, error, refetch } = useQuery(conceptQuery(id));
  const { data: config } = useQuery(configQuery);
  const { data: usage } = useQuery(usageQuery);
  const [notice, setNotice] = useState("");
  const practise = useMutation({
    mutationFn: () =>
      unwrap(
        api.POST("/api/v1/quizzes", {
          body: { resource_id: data!.concept.source_resource_id!, scope: "topic", topic: data!.concept.name, count: 5 },
        }),
      ),
    onMutate: () => setNotice(""),
    onSuccess: ({ covered, quiz }) => {
      if (quiz) router.push(`/quizzes/${quiz.id}`);
      else
        setNotice(
          covered
            ? "No new questions came out of this document. You can still take an earlier quiz again."
            : "The search found no text for this name. On the Quizzes page you can choose a chapter or page instead.",
        );
    },
  });

  if (error) return <ErrorNotice onRetry={() => void refetch()}>{error.message}</ErrorNotice>;
  if (!data) return <Skeleton label="Loading concept" />;
  const { concept: c, needed, evidence } = data;
  const waiting = new Date(c.delayed_from) > new Date();

  return (
    <div className="space-y-10">
      <div>
        <Link href="/progress" className="inline-block py-1 text-sm text-primary underline underline-offset-4">
          Progress
        </Link>
        <h1 className="font-serif text-3xl font-semibold break-words">{c.name}</h1>
      </div>

      <Margin note="Estimate">
        {c.estimate === null ? (
          <>
            <h2 className="font-semibold">Not enough evidence yet</h2>
            <p className="mt-1 text-muted">
              An estimate needs {needed} answers to different questions, and you have {c.answered}.
            </p>
          </>
        ) : (
          <>
            <h2 className="font-semibold">Chance of getting a new question right</h2>
            <p className="mt-1">
              <span className="text-3xl font-semibold tabular-nums">{percent(c.estimate)}</span>{" "}
              <span className="text-muted tabular-nums">
                likely between {percent(c.low!)} and {percent(c.high!)}
              </span>
            </p>
            <p className="mt-1 max-w-prose text-sm text-muted">
              More answers make the range narrower. Lucky guesses count as right, so you may know less than this suggests.
            </p>
          </>
        )}
        {c.answered > 0 && (
          <p className="mt-3 tabular-nums">
            {c.correct} of {plural(c.answered, "answer")} right on the first try.
          </p>
        )}
      </Margin>

      <Margin note="Later check">
        <h2 className="font-semibold">Still right after a day or more</h2>
        <p className="mt-1 tabular-nums">
          {c.delayed_answered
            ? `${c.delayed_correct} of ${plural(c.delayed_answered, "answer")} right.`
            : "Not checked yet."}
        </p>
        <p className="mt-1 max-w-prose text-sm text-muted">
          {waiting
            ? `You saw this recently. New questions count as a later check from ${when(c.delayed_from)}.`
            : "It has been more than a day, so new questions count as a later check now."}
        </p>
        {c.source_resource_id && config && config.ai !== "none" && (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button variant="primary" busy={practise.isPending} onClick={() => practise.mutate()}>
              {practise.isPending ? "Writing questions" : "Make a quiz on this"}
            </Button>
            {usage && (
              <span className="text-sm text-muted tabular-nums">
                {practise.isPending
                  ? "This can take a minute or two."
                  : `${Math.max(0, usage.ai_quizzes_limit - usage.ai_quizzes_today)} of ${usage.ai_quizzes_limit} left today`}
              </span>
            )}
          </div>
        )}
        {c.source_resource_id && config?.ai === "demo" && (
          <p className="mt-3 text-sm text-muted">
            Demo mode: these questions only hide words from your document. No AI model is used.
          </p>
        )}
        {practise.error && (
          <div className="mt-3">
            <ErrorNotice>{practise.error.message}</ErrorNotice>
          </div>
        )}
        <p role="status" className="mt-2 text-sm font-medium">
          {notice}
        </p>
      </Margin>

      <Margin note={plural(evidence.length, "answer")}>
        <h2 className="font-semibold">Where this comes from</h2>
        <ul className="divide-y divide-border">
          {evidence.map((e, i) => (
            <li key={i} className="py-4">
              <p className="mb-1 text-sm text-muted">
                <strong className="font-semibold text-text">
                  {e.kind === "skipped" ? "Not answered" : e.correct ? "Correct" : "Wrong"}
                </strong>
                {` · ${KINDS[e.kind]}`}
              </p>
              <Markdown>{e.prompt}</Markdown>
              <Link
                href={`/quizzes/${e.quiz_id}?attempt=${e.attempt_id}`}
                className="mt-1 inline-block py-1 text-sm text-primary underline underline-offset-4"
              >
                Result from {when(e.submitted_at)}
              </Link>
            </li>
          ))}
        </ul>
      </Margin>
    </div>
  );
}
