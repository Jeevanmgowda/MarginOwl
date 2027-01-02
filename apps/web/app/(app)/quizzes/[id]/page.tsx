"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef } from "react";
import { QuestionResult } from "@/components/question-result";
import { TakeQuiz } from "@/components/take-quiz";
import { WrittenResult } from "@/components/written-result";
import { ErrorNotice, LinkButton, Skeleton } from "@/components/ui";
import { api, unwrap } from "@/lib/api";
import { attemptQuery, configQuery } from "@/lib/queries";
import { useTitle } from "@/lib/use-title";

function Results({ id }: { id: string }) {
  const attempt = useQuery(attemptQuery(id));
  useTitle(attempt.data ? `Results: ${attempt.data.title}` : "Results");
  const heading = useRef<HTMLHeadingElement>(null);
  const loaded = !!attempt.data;
  const queryClient = useQueryClient();
  const { data: config } = useQuery(configQuery);
  const mark = useMutation({
    mutationFn: () => unwrap(api.POST("/api/v1/attempts/{attempt_id}/mark", { params: { path: { attempt_id: id } } })),
    onSuccess: (marked) => queryClient.setQueryData(attemptQuery(id).queryKey, marked),
  });
  const { mutate: startMarking } = mark;
  const waiting = !!attempt.data?.unmarked && !!config && config.ai !== "none";
  const asked = useRef(false);
  useEffect(() => {
    if (!waiting || asked.current) return;
    asked.current = true; // a failure waits for the student, so it cannot use up their answers
    startMarking();
  }, [waiting, startMarking]);
  useEffect(() => {
    if (!loaded) return;
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [loaded]);

  if (attempt.error) return <ErrorNotice onRetry={() => void attempt.refetch()}>{attempt.error.message}</ErrorNotice>;
  if (!attempt.data) return <Skeleton label="Loading results" />;
  const { results, ...quiz } = attempt.data;
  // A mixed exam has both kinds of questions.
  const choices = results.filter((r) => r.options.length);
  const writes = choices.length < results.length;
  const correct = choices.filter((r) => r.correct).length;
  const unanswered = results.filter((r) => r.choice === null && !r.text).length;
  const wrong = choices.filter((r) => r.choice !== null && !r.correct).length;
  const points = results.flatMap((r) => r.points);
  const marked = !quiz.unmarked && unanswered < results.length;
  const revisit = new Map(results.filter((r) => !r.correct && r.concept).map((r) => [r.concept_id ?? r.concept, r]));

  return (
    <div className="mx-auto max-w-2xl">
      <p className="text-sm break-words text-muted">{quiz.title}</p>
      <h1 ref={heading} tabIndex={-1} className="font-serif text-3xl font-semibold tabular-nums outline-none">
        {[
          choices.length && `${correct} of ${choices.length} correct`,
          writes && marked && `${points.filter((p) => p.met).length} of ${points.length} points`,
        ]
          .filter(Boolean)
          .join(", ") || "Your answers"}
      </h1>
      {quiz.exam && <section className="my-5 space-y-3 border-l-2 border-rule pl-4">
        <h2 className="font-semibold">{quiz.score === null ? "Marking pending" : `${quiz.score} / ${quiz.exam.marks} marks`}</h2>
        {!!choices.length && <p>{wrong} wrong · {unanswered} blank · {quiz.exam.penalty} marks deducted per wrong choice.</p>}
        {writes && <p>AI estimates the marks of written answers. Review the feedback below.</p>}
        <h3 className="font-semibold">Recovery plan</h3>
        {quiz.unmarked ? <p>Finish marking for targeted revision.</p> : <ol className="list-decimal space-y-2 pl-5">
          {results.filter(r => r.options.length ? !r.correct : !r.text || r.points.some(p => !p.met)).map(r =>
            <li key={r.id}>Review {r.concept || r.prompt} {quiz.source_resource_id &&
              <Link href={`/read/${quiz.source_resource_id}?page=${r.source_page}`} className="text-primary underline">on page {r.source_page}</Link>}. Explain it from memory, then try a new question.</li>)}
          <li>Check recall with fresh questions after a day.</li>
        </ol>}
        <LinkButton href={`/study?tool=emergency&subject=${quiz.subject_id}&date=${quiz.exam.date}`}>Schedule revision</LinkButton>
      </section>}
      <p className="mt-1 text-muted tabular-nums">
        {choices.length ? `${wrong} wrong, ${unanswered} not answered.` : `${unanswered} not answered.`}
        {quiz.late && " The time ran out, so only the answers saved before then count."}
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
      {writes && (
        <div className="mt-6">
          <p role="status" className="text-sm font-medium">
            {mark.isPending && "AI is marking your answers. This can take a minute."}
          </p>
          {mark.error && <ErrorNotice onRetry={() => mark.mutate()}>{mark.error.message}</ErrorNotice>}
          {quiz.unmarked && config?.ai === "none" && (
            <p className="text-sm">AI is not set up on this server, so compare your answers with the points yourself.</p>
          )}
        </div>
      )}
      <p className="mt-6 rounded-md bg-sunken p-3 text-sm">
        {writes && "The marks of written answers are the opinion of an AI. They do not change your estimates on Progress. "}
        The questions and answers were written automatically from your document and can be wrong. If one looks odd, check
        its source.
      </p>
      <ol className="mt-2 divide-y divide-border">
        {results.map((r, i) => (
          <li key={r.id} className="py-6">
            {!r.options.length ? (
              <WrittenResult
                result={r}
                label={`Question ${i + 1}`}
                subjectId={quiz.subject_id}
                source={{ id: quiz.source_resource_id, title: quiz.source_title }}
              />
            ) : (
              <QuestionResult
                result={r}
                label={`Question ${i + 1}`}
                note={r.concept}
                subjectId={quiz.subject_id}
                attemptId={quiz.retake ? undefined : id}
                source={{ id: quiz.source_resource_id, title: quiz.source_title }}
              />
            )}
          </li>
        ))}
      </ol>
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
