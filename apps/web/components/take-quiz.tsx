"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api, unwrap, type Answer, type QuizDraft } from "@/lib/api";
import { clock, plural } from "@/lib/format";
import { attemptQuery, quizQuery } from "@/lib/queries";
import { useTitle } from "@/lib/use-title";
import { Markdown } from "./markdown";
import { Button, Dialog, ErrorNotice, Skeleton } from "./ui";

type Answers = Record<string, Pick<Answer, "choice" | "text">>;
const isGiven = (a?: Answers[string]) => a?.choice != null || !!a?.text?.trim();
const toList = (answers: Answers): Answer[] => Object.entries(answers).map(([question_id, a]) => ({ question_id, ...a }));

export function TakeQuiz({ id }: { id: string }) {
  const quiz = useQuery(quizQuery(id));
  useTitle(quiz.data?.title ?? "Quiz");
  const [draft, setDraft] = useState<(QuizDraft & { endsAt: number | null }) | null>(null);
  // Not a mutation of the kind that refreshes every list, because nothing the lists show has changed.
  const open = useMutation({
    meta: { quiet: true },
    // Counted from when the request started, so a slow response does not overestimate time left.
    mutationFn: async () => {
      const sentAt = Date.now();
      const data = await unwrap(api.POST("/api/v1/quizzes/{quiz_id}/draft", { params: { path: { quiz_id: id } } }));
      return { ...data, endsAt: data.seconds_left === null ? null : sentAt + data.seconds_left * 1000 };
    },
    onSuccess: setDraft,
  });
  const { mutate: start } = open;
  const goesOn = quiz.data && (!quiz.data.time_limit || quiz.data.started);
  useEffect(() => {
    if (goesOn) start();
  }, [goesOn, start]);

  const error = quiz.error ?? open.error;
  if (error) return <ErrorNotice onRetry={() => (quiz.error ? void quiz.refetch() : start())}>{error.message}</ErrorNotice>;
  if (!quiz.data || (goesOn && !draft)) return <Skeleton label="Loading quiz" />;
  const { title, question_count, time_limit } = quiz.data;
  if (draft) return <Questions exam={!!quiz.data.exam} id={id} title={title} draft={draft} />;
  return (
    <div className="mx-auto max-w-2xl border-l-2 border-rule pl-5">
      <h1 className="font-serif text-3xl font-semibold break-words">{title}</h1>
      <p className="mt-2 text-muted">
        {plural(question_count, "question")} in {plural(time_limit!, "minute")}. The time runs on when you leave or reload this page. When it is
        over, the answers you have given are checked.
      </p>
      {quiz.data.exam && <p className="mt-3">{quiz.data.exam.date} · {quiz.data.exam.difficulty} · {quiz.data.exam.marks} marks divided equally among the questions. Each wrong answer costs {quiz.data.exam.penalty} marks. Blanks score zero.</p>}
      <div className="mt-5">
        <Button variant="primary" busy={open.isPending} onClick={() => start()}>
          Start
        </Button>
      </div>
    </div>
  );
}

function Questions({
  exam,
  id,
  title,
  draft: { operation_id, questions, endsAt, answers: saved, flags: originalFlags },
}: {
  exam: boolean;
  id: string;
  title: string;
  draft: QuizDraft & { endsAt: number | null };
}) {
  const written = questions.some((q) => !q.options.length);
  const mixed = written && questions.some((q) => q.options.length);
  const router = useRouter();
  const queryClient = useQueryClient();
  const [answers, setAnswers] = useState<Answers>(() =>
    Object.fromEntries(saved.map(({ question_id, choice, text }) => [question_id, { choice, text }])),
  );
  const [flags, setFlags] = useState(originalFlags);
  const [fullscreenError, setFullscreenError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const submit = useMutation({
    mutationFn: () =>
      unwrap(
        // Trying again after a lost connection reuses the id, so one attempt can never be counted twice.
        api.POST("/api/v1/quizzes/{quiz_id}/attempts", {
          params: { path: { quiz_id: id } },
          body: { operation_id, answers: toList(answers) },
        }),
      ),
    onSettled: () => setConfirming(false),
    onSuccess: (attempt) => {
      if (exam && document.fullscreenElement) void document.exitFullscreen();
      queryClient.setQueryData(attemptQuery(attempt.id).queryKey, attempt);
      // Otherwise taking a timed quiz again would start the clock before the student does.
      queryClient.setQueryData(quizQuery(id).queryKey, (q) => q && { ...q, started: false });
      router.replace(`/quizzes/${id}?attempt=${attempt.id}`);
    },
  });

  // Saved shortly after each change, so a reload or another device goes on from here.
  const first = useRef(true);
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const latestSave = useRef(0);
  const dirtyRef = useRef(false);
  const pendingRef = useRef<{ answers: Answer[]; flags: string[] } | null>(null);
  const locked = submit.isPending || submit.isError || submit.isSuccess;
  const lockedRef = useRef(locked);
  useEffect(() => {
    lockedRef.current = locked;
  }, [locked]);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (locked) return;
    const seq = ++latestSave.current;
    const snapshot = { answers: toList(answers), flags };
    pendingRef.current = snapshot;
    const timer = setTimeout(() => {
      pendingRef.current = null;
      saveChain.current = saveChain.current.then(async () => {
        if (latestSave.current !== seq) return;
        try {
          await unwrap(
            api.PUT("/api/v1/quizzes/{quiz_id}/draft", { params: { path: { quiz_id: id } }, body: { operation_id, ...snapshot } }),
          );
          if (latestSave.current === seq) {
            dirtyRef.current = false;
            setUnsaved(false);
          }
        } catch {
          if (latestSave.current === seq) {
            dirtyRef.current = true;
            setUnsaved(true);
          }
        }
      });
    }, 500);
    return () => clearTimeout(timer);
  }, [answers, flags, id, operation_id, locked]);

  useEffect(
    () => () => {
      const snapshot = pendingRef.current;
      if (!snapshot || !dirtyRef.current || lockedRef.current) return;
      pendingRef.current = null;
      void api.PUT("/api/v1/quizzes/{quiz_id}/draft", {
        params: { path: { quiz_id: id } },
        body: { operation_id, ...snapshot },
        keepalive: true,
      });
    },
    [id, operation_id],
  );

  useEffect(() => {
    if (!unsaved || locked) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved, locked]);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (endsAt === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [endsAt]);
  const left = endsAt === null ? null : Math.max(0, Math.ceil((endsAt - now) / 1000));
  const timeIsUp = left === 0;
  const { mutate: send } = submit;
  const sent = useRef(false);
  useEffect(() => {
    if (!timeIsUp || sent.current) return;
    sent.current = true;
    send();
  }, [timeIsUp, send]);

  const change = (question: string, answer: Answers[string]) => {
    dirtyRef.current = true;
    setUnsaved(true);
    setAnswers((a) => ({ ...a, [question]: answer }));
  };
  const missing = questions.filter((q) => !isGiven(answers[q.id])).length;
  // The first try may have been saved, so a retry must send the same answers.
  const disabled = submit.isPending || submit.isError || timeIsUp;

  return (
    <form
      data-exam={exam || undefined}
      className="mx-auto max-w-2xl"
      onSubmit={(e) => {
        e.preventDefault();
        if (missing) setConfirming(true);
        else submit.mutate();
      }}
    >
      <h1 className="font-serif text-3xl font-semibold break-words">{title}</h1>
      <p className="mt-2 text-muted">
        {mixed
          ? "Choose one answer where there are options, and write a few sentences elsewhere. AI marks the written answers after you finish."
          : written
          ? "Answer in a few sentences. AI marks your answers after you finish, and shows what a good answer has to say."
          : "Each question has one correct answer. Nothing is checked until you finish."}
      </p>
      {exam && <section className="mt-4 space-y-3">
        <Button onClick={async () => {
          try {
            if (document.fullscreenElement) await document.exitFullscreen();
            else await document.documentElement.requestFullscreen();
            setFullscreenError("");
          } catch { setFullscreenError("Full screen is unavailable in this browser."); }
        }}>Toggle full screen</Button>
        {fullscreenError && <p role="status">{fullscreenError}</p>}
        <nav aria-label="Question navigation" className="flex flex-wrap gap-2">
          {questions.map((q,i) => <Button key={q.id} onClick={() => document.getElementById("n-"+q.id)?.focus()}
            aria-label={`Question ${i+1}, ${isGiven(answers[q.id]) ? "answered" : "blank"}${flags.includes(q.id) ? ", flagged" : ""}`}>
            {i+1}{flags.includes(q.id) ? " ⚑" : isGiven(answers[q.id]) ? " ✓" : ""}
          </Button>)}
        </nav>
      </section>}
      <ol className="mt-4 divide-y divide-border">
        {questions.map((q, i) => (
          <li key={q.id} className="py-6">
            <p tabIndex={-1} id={`n-${q.id}`} className="mb-1 text-sm text-muted tabular-nums">
              Question {i + 1} of {questions.length}
            </p>
            {exam && <Button className="mb-3" disabled={disabled} aria-pressed={flags.includes(q.id)}
              onClick={() => { dirtyRef.current = true; setUnsaved(true); setFlags(prev => prev.includes(q.id) ? prev.filter(x => x !== q.id) : [...prev, q.id]); }}>
              {flags.includes(q.id) ? "Remove flag" : "Mark for review"}
            </Button>}
            <div id={`q-${q.id}`}>
              <Markdown>{q.prompt}</Markdown>
            </div>
            {!q.options.length ? (
              <textarea
                aria-labelledby={`n-${q.id} q-${q.id}`}
                rows={6}
                maxLength={4000}
                value={answers[q.id]?.text ?? ""}
                disabled={disabled}
                onChange={(e) => change(q.id, { choice: null, text: e.target.value })}
                className="control mt-4 scroll-mb-40"
              />
            ) : (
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
                      checked={answers[q.id]?.choice === choice}
                      disabled={disabled}
                      onChange={() => change(q.id, { choice, text: null })}
                      className="mt-1.5 size-4 shrink-0 scroll-mb-40 accent-primary"
                    />
                    <div className="min-w-0 flex-1">
                      <Markdown>{option}</Markdown>
                    </div>
                  </label>
                ))}
              </div>
            )}
          </li>
        ))}
      </ol>
      {submit.error && <ErrorNotice onRetry={() => submit.mutate()}>{submit.error.message}</ErrorNotice>}
      <div className="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] flex items-center justify-between gap-3 border-t border-border bg-background py-3 md:bottom-0">
        <div className="text-sm text-muted tabular-nums">
          {left !== null && (
            <p role="timer" className="font-medium text-text">
              {timeIsUp ? "Time is up" : `${clock(left)} left`}
            </p>
          )}
          <p role="status">
            {submit.isError ? "Your answers are kept. Try again to see the results." : `${questions.length - missing} of ${questions.length} answered`}
            {unsaved && !submit.isError && ". Not saved yet, so do not close this page."}
            {left !== null && left > 0 && left <= 60 && ". Less than a minute left."}
          </p>
        </div>
        <Button type="submit" variant="primary" busy={submit.isPending}>
          {written ? "Finish" : "Check my answers"}
        </Button>
      </div>
      <Dialog
        open={confirming && !timeIsUp}
        onClose={() => setConfirming(false)}
        title={`${plural(missing, "question")} not answered`}
        description="You will see the answers next, so you cannot come back to this attempt."
      >
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={() => setConfirming(false)}>Keep answering</Button>
          <Button variant="primary" busy={submit.isPending} onClick={() => submit.mutate()}>
            {written ? "Finish anyway" : "Check anyway"}
          </Button>
        </div>
      </Dialog>
    </form>
  );
}
