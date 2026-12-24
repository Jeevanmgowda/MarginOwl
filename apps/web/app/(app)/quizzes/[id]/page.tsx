"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { CardDialog, type CardDraft } from "@/components/card-dialog";
import { Markdown } from "@/components/markdown";
import { SourceLink } from "@/components/source-link";
import { Button, Dialog, ErrorNotice, LinkButton, Skeleton } from "@/components/ui";
import { api, unwrap } from "@/lib/api";
import { plural } from "@/lib/format";
import { attemptQuery, quizQuery } from "@/lib/queries";

function TakeQuiz({ id }: { id: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const quiz = useQuery(quizQuery(id));
  // shortcut: answers are lost when the page is reloaded, save them on the server when timed exams are built
  const [choices, setChoices] = useState<Record<string, number>>({});
  const [confirming, setConfirming] = useState(false);
  // Trying again after a lost connection reuses the id, so one attempt can never be counted twice.
  const [operationId] = useState(() => crypto.randomUUID());
  const submit = useMutation({
    mutationFn: () =>
      unwrap(
        api.POST("/api/v1/quizzes/{quiz_id}/attempts", {
          params: { path: { quiz_id: id } },
          body: {
            operation_id: operationId,
            answers: Object.entries(choices).map(([question_id, choice]) => ({ question_id, choice })),
          },
        }),
      ),
    onSettled: () => setConfirming(false),
    onSuccess: (attempt) => {
      queryClient.setQueryData(attemptQuery(attempt.id).queryKey, attempt);
      router.replace(`/quizzes/${id}?attempt=${attempt.id}`);
    },
  });

  if (quiz.error) return <ErrorNotice onRetry={() => void quiz.refetch()}>{quiz.error.message}</ErrorNotice>;
  if (!quiz.data) return <Skeleton label="Loading quiz" />;
  const { title, questions } = quiz.data;
  const missing = questions.length - Object.keys(choices).length;

  return (
    <form
      className="mx-auto max-w-2xl"
      onSubmit={(e) => {
        e.preventDefault();
        if (missing) setConfirming(true);
        else submit.mutate();
      }}
    >
      <h1 className="font-serif text-3xl font-semibold break-words">{title}</h1>
      <p className="mt-2 text-muted">Each question has one correct answer. Nothing is checked until you finish.</p>
      <ol className="mt-4 divide-y divide-border">
        {questions.map((q, i) => (
          <li key={q.id} className="py-6">
            <p id={`n-${q.id}`} className="mb-1 text-sm text-muted tabular-nums">
              Question {i + 1} of {questions.length}
            </p>
            <div id={`q-${q.id}`}>
              <Markdown>{q.prompt}</Markdown>
            </div>
            <div role="radiogroup" aria-labelledby={`n-${q.id} q-${q.id}`} className="mt-4 grid gap-2">
              {q.options.map((option, choice) => (
                <label
                  key={choice}
                  className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-strong px-4 py-2 transition-colors duration-150 hover:bg-sunken has-checked:border-primary has-checked:bg-primary-soft"
                >
                  <input
                    type="radio"
                    name={q.id}
                    aria-label={option} // rendered maths alone gives a control no name
                    checked={choices[q.id] === choice}
                    // The first try may have been saved, so a retry must send the same answers.
                    disabled={submit.isPending || submit.isError}
                    onChange={() => setChoices((c) => ({ ...c, [q.id]: choice }))}
                    className="mt-1.5 size-4 shrink-0 scroll-mb-40 accent-primary"
                  />
                  <div className="min-w-0 flex-1">
                    <Markdown>{option}</Markdown>
                  </div>
                </label>
              ))}
            </div>
          </li>
        ))}
      </ol>
      {submit.error && <ErrorNotice onRetry={() => submit.mutate()}>{submit.error.message}</ErrorNotice>}
      <div className="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] flex items-center justify-between gap-3 border-t border-border bg-background py-3 md:bottom-0">
        <p role="status" className="text-sm text-muted tabular-nums">
          {submit.isError ? "Your answers are kept. Try again to see the results." : `${questions.length - missing} of ${questions.length} answered`}
        </p>
        <Button type="submit" variant="primary" busy={submit.isPending}>
          Check my answers
        </Button>
      </div>
      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={`${plural(missing, "question")} not answered`}
        description="You will see the answers next, so you cannot come back to this attempt."
      >
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={() => setConfirming(false)}>Keep answering</Button>
          <Button variant="primary" busy={submit.isPending} onClick={() => submit.mutate()}>
            Check anyway
          </Button>
        </div>
      </Dialog>
    </form>
  );
}

function Results({ id }: { id: string }) {
  const attempt = useQuery(attemptQuery(id));
  const [draft, setDraft] = useState<CardDraft | null>(null);
  const [making, setMaking] = useState("");
  const [saved, setSaved] = useState<string[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  const loaded = !!attempt.data;
  useEffect(() => {
    if (!loaded) return;
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [loaded]);

  if (attempt.error) return <ErrorNotice onRetry={() => void attempt.refetch()}>{attempt.error.message}</ErrorNotice>;
  if (!attempt.data) return <Skeleton label="Loading results" />;
  const { results, ...quiz } = attempt.data;
  const correct = results.filter((r) => r.correct).length;
  const unanswered = results.filter((r) => r.choice === null).length;
  const wrong = results.length - correct - unanswered;
  const revisit = new Map(results.filter((r) => !r.correct && r.concept).map((r) => [r.concept_id ?? r.concept, r]));

  return (
    <div className="mx-auto max-w-2xl">
      <p className="text-sm break-words text-muted">{quiz.title}</p>
      <h1 ref={heading} tabIndex={-1} className="font-serif text-3xl font-semibold tabular-nums outline-none">
        {correct} of {results.length} correct
      </h1>
      <p className="mt-1 text-muted tabular-nums">
        {wrong} wrong, {unanswered} not answered.
        {quiz.retake && " You had already seen these answers, so this says less about what you know."}
      </p>
      {!!revisit.size && (
        <>
          <h2 className="mt-6 text-lg font-semibold">Go over again</h2>
          <ul className="mt-1 list-disc pl-5">
            {[...revisit].map(([key, r]) => (
              <li key={key} className="break-words">
                {r.concept_id ? (
                  <Link
                    href={`/progress/concepts/${r.concept_id}`}
                    className="inline-block py-1 text-primary underline underline-offset-4"
                  >
                    {r.concept}
                  </Link>
                ) : (
                  r.concept
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="mt-6 flex flex-wrap gap-2">
        <LinkButton href="/quizzes" variant="primary">
          Back to quizzes
        </LinkButton>
        <LinkButton href={`/quizzes/${quiz.quiz_id}`}>Take again</LinkButton>
      </div>
      <p className="mt-6 rounded-md bg-sunken p-3 text-sm">
        The questions and answers were written automatically from your document and can be wrong. If one looks odd, check
        its source.
      </p>
      <ol className="mt-2 divide-y divide-border">
        {results.map((r, i) => (
          <li key={r.id} className="py-6">
            <article aria-label={`Question ${i + 1}`} className="border-l-2 border-rule pl-4">
              <p className="mb-2 text-sm text-muted">
                <strong className="font-semibold text-text">
                  {r.correct ? "Correct" : r.choice === null ? "Not answered" : "Wrong"}
                </strong>
                {r.concept && ` · ${r.concept}`}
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
                <Markdown>{r.options[r.correct_option] ?? ""}</Markdown>
              </div>
              {r.explanation && (
                <div className="mt-3">
                  <p className="text-sm text-muted">Why</p>
                  <Markdown>{r.explanation}</Markdown>
                </div>
              )}
              <SourceLink
                resourceId={quiz.source_resource_id}
                title={quiz.source_title}
                page={r.source_page}
                quote={r.source_quote}
              />
              {!r.correct && (
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <Button
                    onClick={() => {
                      setMaking(r.id);
                      setDraft({
                        subject_id: quiz.subject_id,
                        kind: "multiple_choice",
                        front: r.prompt,
                        back: r.options[r.correct_option] ?? "",
                        choices: r.options.filter((_, n) => n !== r.correct_option),
                        source: quiz.source_resource_id
                          ? { resource_id: quiz.source_resource_id, title: quiz.source_title, page: r.source_page, quote: r.source_quote }
                          : undefined,
                      });
                    }}
                  >
                    Make a flashcard
                  </Button>
                  <span role="status" className="text-sm">
                    {saved.includes(r.id) && "Flashcard saved. It is due for review now."}
                  </span>
                </div>
              )}
            </article>
          </li>
        ))}
      </ol>
      <CardDialog
        draft={draft}
        onClose={() => setDraft(null)}
        onSaved={() => setSaved((ids) => [...ids, making])}
      />
    </div>
  );
}

function Quiz() {
  const { id } = useParams<{ id: string }>();
  const attempt = useSearchParams().get("attempt");
  return attempt ? <Results key={attempt} id={attempt} /> : <TakeQuiz key={id} id={id} />;
}

export default function QuizPage() {
  return (
    <Suspense fallback={<Skeleton label="Loading quiz" />}>
      <Quiz />
    </Suspense>
  );
}
