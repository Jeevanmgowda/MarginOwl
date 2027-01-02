"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Suspense, useState } from "react";
import { PartFields, usePart } from "@/components/part-fields";
import { Button, ConfirmDelete, ErrorNotice, Field, IconButton, LinkButton, Skeleton } from "@/components/ui";
import { api, unwrap, type Quiz } from "@/lib/api";
import { plural } from "@/lib/format";
import { configQuery, quizzesQuery, subjectsQuery, usageQuery } from "@/lib/queries";
import { useTitle } from "@/lib/use-title";

function Quizzes() {
  useTitle("Quizzes");
  const router = useRouter();
  const part = usePart();
  const { data: config } = useQuery(configQuery);
  const { data: usage } = useQuery(usageQuery);
  const { data: subjects } = useQuery(subjectsQuery);
  const quizzes = useQuery(quizzesQuery);
  const [notice, setNotice] = useState("");
  const [kind, setKind] = useState<Quiz["kind"]>("multiple_choice");
  const [deleting, setDeleting] = useState<Quiz | null>(null);
  const make = useMutation({
    mutationFn: (form: FormData) =>
      unwrap(
        api.POST("/api/v1/quizzes", {
          body: { ...part.body(form), kind, time_limit: Number(form.get("time_limit")) || null },
        }),
      ),
    onMutate: () => setNotice(""),
    onSuccess: ({ covered, quiz }) => {
      if (quiz) router.push(`/quizzes/${quiz.id}`);
      else
        setNotice(
          covered
            ? "No usable questions came out of this. Try another part of the document."
            : "This document has no text about that. Try another topic or page.",
        );
    },
  });
  const remove = useMutation({
    mutationFn: () => unwrap(api.DELETE("/api/v1/quizzes/{quiz_id}", { params: { path: { quiz_id: deleting!.id } } })),
    onSuccess: () => setDeleting(null),
  });
  const loadError = part.resources.error ?? quizzes.error;

  if (loadError) {
    const retry = () => void Promise.all([part.resources.refetch(), quizzes.refetch()]);
    return <ErrorNotice onRetry={retry}>{loadError.message}</ErrorNotice>;
  }
  if (!part.ready || !quizzes.data || !config) return <Skeleton label="Loading quizzes" />;

  return (
    <>
      <h1 className="font-serif text-3xl font-semibold">Quizzes</h1>
      <LinkButton href="/study?tool=exam" className="my-3">Practice exam</LinkButton>
      <p className="mt-2 mb-6 max-w-prose text-muted">
        Owl writes questions from your document. You see the answers, with their sources, after you finish.
      </p>
      {config.ai === "none" && (
        <p className="rounded-md bg-sunken p-3 text-sm">AI is not set up on this server, so Owl cannot write quizzes.</p>
      )}
      {config.ai === "demo" && (
        <p className="mb-4 rounded-md bg-sunken p-3 text-sm">
          Demo mode: these questions only hide words from your document. No AI model is used.
        </p>
      )}
      {config.ai !== "none" && !part.resource && (
        <div>
          <p className="mb-4 text-muted">A quiz is written from a document. Upload one first.</p>
          <LinkButton href="/library">Go to library</LinkButton>
        </div>
      )}
      {config.ai !== "none" && part.resource && (
        <form
          className="grid max-w-2xl gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            make.mutate(new FormData(e.currentTarget));
          }}
        >
          <PartFields part={part} counts={kind === "written" ? [2, 3, 5] : [5, 10, 15]} />
          <Field label="Kind of answers" hint={kind === "written" ? "AI marks these. The marks do not change your estimates." : undefined}>
            <select value={kind} onChange={(e) => setKind(e.target.value as Quiz["kind"])} className="control">
              <option value="multiple_choice">Multiple choice</option>
              <option value="written">Written</option>
            </select>
          </Field>
          <Field label="Time limit">
            <select name="time_limit" defaultValue="" className="control">
              <option value="">None</option>
              {[5, 10, 15, 20, 30, 45, 60].map((n) => (
                <option key={n} value={n}>
                  {n} minutes
                </option>
              ))}
            </select>
          </Field>
          <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
            <Button type="submit" variant="primary" busy={make.isPending}>
              {make.isPending ? "Writing questions" : "Make quiz"}
            </Button>
            {usage && (
              <span className="text-sm text-muted tabular-nums">
                {make.isPending
                  ? "This can take a minute or two."
                  : `${Math.max(0, usage.ai_quizzes_limit - usage.ai_quizzes_today)} of ${usage.ai_quizzes_limit} left today`}
              </span>
            )}
          </div>
          {make.error && (
            <div className="sm:col-span-2">
              <ErrorNotice>{make.error.message}</ErrorNotice>
            </div>
          )}
        </form>
      )}
      <p role="status" className="mt-4 min-h-6 text-sm font-medium">
        {notice}
      </p>

      <h2 className="mt-4 mb-1 text-lg font-semibold">Your quizzes</h2>
      {!quizzes.data.length && <p className="text-muted">Quizzes you make will be listed here.</p>}
      {!!quizzes.data.length && (
        <ul className="divide-y divide-border border-y border-border">
          {quizzes.data.map((q) => (
            <li key={q.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
              <div className="min-w-48 flex-1">
                <p className="font-medium break-words">{q.title}</p>
                <p className="text-sm break-words text-muted tabular-nums">
                  {subjects?.find((s) => s.id === q.subject_id)?.name}
                  {q.title !== q.source_title && ` · ${q.source_title}`} · {plural(q.question_count, "question")}
                  {q.kind !== "multiple_choice" && ` · ${q.kind}`}
                  {q.time_limit && ` · ${plural(q.time_limit, "minute")}`}
                </p>
                {q.last_attempt_id && (
                  <Link
                    href={`/quizzes/${q.id}?attempt=${q.last_attempt_id}`}
                    className="inline-flex min-h-11 items-center text-sm text-primary tabular-nums underline underline-offset-4"
                  >
                    {q.kind !== "multiple_choice" ? "Last answers and marks" : `Last result: ${q.last_correct} of ${q.question_count} correct`}
                  </Link>
                )}
              </div>
              <div className="ml-auto flex items-center gap-1">
                <LinkButton href={`/quizzes/${q.id}`} aria-label={`${q.attempts ? "Take again" : "Take quiz"}: ${q.title}`}>
                  {q.attempts ? "Take again" : "Take quiz"}
                </LinkButton>
                <IconButton label={`Delete quiz: ${q.title}`} onClick={() => setDeleting(q)}>
                  <Trash2 aria-hidden className="size-4" />
                </IconButton>
              </div>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDelete
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title="Delete this quiz?"
        description="Its questions and all your results for it will be deleted, and those answers stop counting on your Progress page, along with any mix-ups found only in them. This cannot be undone."
        action="Delete quiz"
        mutation={remove}
      />
    </>
  );
}

export default function QuizzesPage() {
  return (
    <Suspense fallback={<Skeleton label="Loading quizzes" />}>
      <Quizzes />
    </Suspense>
  );
}
