"use client";

import { useQuery } from "@tanstack/react-query";
import { BookOpen, Brain, CalendarDays, ChevronRight, Sun } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ConceptQuiz, MakeQuiz } from "@/components/make-quiz";
import { TaskAction, taskReason, taskTitle, useDone } from "@/components/plan-task";
import { SubjectDialog } from "@/components/subject-dialog";
import { Button, ErrorNotice, LinkButton, Margin, Skeleton } from "@/components/ui";
import { daysUntil, greeting, inDays, isOpen, plural, shortDate } from "@/lib/format";
import { configQuery, dueQuery, followUp, isPending, masteryQuery, meQuery, mixupsQuery, planQuery, resourcesQuery, subjectsQuery, usageQuery } from "@/lib/queries";
import { useSample } from "@/lib/use-sample";
import { useRouter } from "next/navigation";
import { useTitle } from "@/lib/use-title";

export default function Today() {
  useTitle("Today");
  const router = useRouter();
  const subjects = useQuery(subjectsQuery);
  const resources = useQuery(resourcesQuery);
  const due = useQuery(dueQuery);
  const me = useQuery(meQuery);
  const mixups = useQuery(mixupsQuery);
  const mastery = useQuery(masteryQuery);
  const config = useQuery(configQuery);
  const usage = useQuery(usageQuery);
  const plan = useQuery(planQuery);
  const today = plan.data?.days[0];
  const done = useDone(today?.day);
  const sample = useSample();
  const [creating, setCreating] = useState(false);

  const isNew = !!me.data && !me.data.onboarded_at;
  useEffect(() => {
    if (isNew) router.replace("/welcome");
  }, [isNew, router]);

  const needed = [subjects, resources, due, me, mixups, mastery, config, usage];
  const failed = needed.find((q) => q.error);
  if (failed) {
    const retry = () => needed.forEach((q) => void q.refetch());
    return <ErrorNotice onRetry={retry}>{failed.error!.message}</ErrorNotice>;
  }
  if (!subjects.data || !resources.data || !due.data || !me.data || !mixups.data || !mastery.data || !config.data || !usage.data || isNew)
    return <Skeleton label="Loading your day" />;

  const readable = resources.data.filter((r) => r.status === "ready" || r.status === "partial");
  const opened = readable
    .filter((r) => r.last_opened_at)
    .sort((a, b) => b.last_opened_at!.localeCompare(a.last_opened_at!));
  const next = opened[0] ?? readable[0];
  const exams = subjects.data
    .filter((s) => s.exam_date && daysUntil(s.exam_date) >= 0)
    .sort((a, b) => a.exam_date!.localeCompare(b.exam_date!));
  const firstSubject = subjects.data[0];

  const canCheck = config.data.ai !== "none" && usage.data.ai_quizzes_today < usage.data.ai_quizzes_limit;
  const check = mixups.data.find((m) => isOpen(m) && m.source_resource_id && new Date(m.delayed_from) <= new Date());

  // Answered once and never checked again. The list starts with the lowest estimate.
  const fading = mastery.data.concepts.find(
    (c) => c.source_resource_id && c.answered > 0 && !c.delayed_answered && new Date(c.delayed_from) <= new Date(),
  );

  // One recommendation, always with its reason. Memory fades on a schedule, so due cards come first.
  let step: { title: string; reason: string; action: React.ReactNode };
  let recommendedDocument: string | undefined;
  const task = today?.tasks[0];
  if (today && task) {
    step = {
      title: task.cards && task.cards < due.data.total ? `Review ${task.cards} of ${due.data.total} flashcards` : taskTitle(task),
      reason: `${taskReason(task, today.day)} It takes about ${plural(task.minutes, "minute")}.`,
      action: (
        <>
          <TaskAction task={task} done={done} />
          {task.kind === "study" && (
            <LinkButton href={`/read/${task.topic!.resource_id}?page=${task.topic!.first_page}`} className="mt-3">
              Open page {task.topic!.first_page}
            </LinkButton>
          )}
        </>
      ),
    };
  } else if (today && today.used >= today.minutes) {
    step = {
      title: today.minutes ? "You have used your study time for today" : "Today is a day off",
      reason: today.minutes ? `You planned ${today.minutes} minutes. You can stop here.` : "Your plan continues on the next study day.",
      action: <LinkButton href="/plan">Open study plan</LinkButton>,
    };
  } else if (due.data.total) {
    step = {
      title: `Review ${plural(due.data.total, "flashcard")}`,
      reason: "These are due now. Reviewing them before anything else keeps them from fading.",
      action: (
        <LinkButton href="/review" variant="primary">
          Start review
        </LinkButton>
      ),
    };
  } else if (check && canCheck && !today) {
    step = {
      title: `Check ${check.concept} again`,
      // The wrong idea is not named here, because that would show which answers to avoid.
      reason: `You may have mixed something up in ${plural(check.chosen, "question")}. A day has passed, so new questions show what stayed with you.`,
      action: (
        <MakeQuiz
          request={() => followUp(check.id)}
          label="Check with new questions"
          notCovered="The page behind this has no text to write questions from."
        />
      ),
    };
  } else if (fading && canCheck && !today) {
    step = {
      title: `Check ${fading.name} again`,
      reason: `You had ${fading.correct} of ${plural(fading.answered, "answer")} right. A day has passed, so new questions show what stayed with you.`,
      action: <ConceptQuiz concept={fading} label="Make a short quiz" />,
    };
  } else if (next) {
    recommendedDocument = next.id;
    step = {
      title: `${next.last_opened_at ? "Continue" : "Start"} ${next.title.replace(/\.(pdf|docx|pptx)$/i, "")}`,
      reason: next.last_opened_at
        ? `No flashcards are due. You stopped on page ${next.last_page} of ${next.page_count}.`
        : "It has been read and is ready for your questions.",
      action: (
        <LinkButton href={`/read/${next.id}`} variant="primary">
          Open document
        </LinkButton>
      ),
    };
  } else if (firstSubject) {
    const working = resources.data.some((r) => isPending(r.status));
    step = {
      title: working ? "Your document is being read" : "Upload your first document",
      reason: working
        ? "This usually takes under a minute. You can ask questions as soon as it finishes."
        : "Lecture notes or a textbook chapter both work well. Owl answers from what you upload.",
      action: (
        <LinkButton href={`/library/${firstSubject.id}`} variant="primary">
          Open {firstSubject.name}
        </LinkButton>
      ),
    };
  } else {
    step = {
      title: "Create your first subject",
      reason: "A subject keeps its documents, questions and flashcards together.",
      action: (
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => setCreating(true)}>
            Create subject
          </Button>
          <Button busy={sample.isPending} onClick={() => sample.mutate()}>
            Use a sample
          </Button>
        </div>
      ),
    };
  }

  const otherReading = opened.filter((r) => r.id !== recommendedDocument);
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-4">
        <span className="flex items-center gap-2 font-semibold"><Sun aria-hidden className="size-5 text-primary" /> Today</span>
        {me.data.display_name && <p className="text-sm wrap-anywhere text-muted">{greeting(me.data.display_name)}</p>}
      </div>
      <Margin note="Up next">
        <h1 className="font-serif text-3xl leading-tight font-semibold sm:text-4xl lg:text-[2.625rem]">{step.title}</h1>
        <p className="mt-3 max-w-prose leading-relaxed text-muted">{step.reason}</p>
        <div className="mt-5">{step.action}</div>

        <div className="mt-3 empty:hidden">{done.notice}</div>
        {plan.isPending && (
          <p role="status" className="mt-2 text-sm text-muted">
            Loading study plan...
          </p>
        )}
        {plan.error && !plan.data && (
          <div className="mt-3">
            <ErrorNotice onRetry={() => void plan.refetch()}>{plan.error.message}</ErrorNotice>
          </div>
        )}
        {sample.error && <ErrorNotice>{sample.error.message}</ErrorNotice>}
      </Margin>
      <Margin note="Shortcuts">
        <div className="flex flex-wrap gap-x-6 gap-y-1">
          <Link href="/study" className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-primary underline-offset-4 hover:underline">
            <Brain aria-hidden className="size-4" /> Study tools
          </Link>
          {!!subjects.data.length && !plan.isPending && !(plan.error && !plan.data) && (
            <Link href="/plan" className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-primary underline-offset-4 hover:underline">
              <CalendarDays aria-hidden className="size-4" />
              {today ? "See the whole study plan" : "Make a study plan"}
            </Link>
          )}
        </div>
      </Margin>
      {!!otherReading.length && (
        <Margin note="Reading">
          <h2 className="sr-only">Continue reading</h2>
          <ul className="divide-y divide-border">
            {otherReading.slice(0, 4).map((r) => (
              <li key={r.id}>
                <Link href={`/read/${r.id}`} className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 rounded-md py-3 hover:bg-sunken hover:text-primary sm:px-2">
                  <BookOpen aria-hidden className="hidden size-5 text-accent sm:block" />
                  <span className="min-w-0 flex-auto basis-40 font-medium wrap-anywhere">{r.title}</span>
                  <span className="shrink-0 text-sm text-muted tabular-nums">
                    Page {r.last_page} of {r.page_count}
                  </span>
                  <ChevronRight aria-hidden className="ml-auto size-4 text-muted" />
                </Link>
              </li>
            ))}
          </ul>
        </Margin>
      )}
      {!!exams.length && (
        <Margin note="Exams">
          <h2 className="sr-only">Upcoming exams</h2>
          <ul className="divide-y divide-border">
            {exams.map((s) => (
              <li key={s.id}>
                <Link href={`/library/${s.id}`} className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 rounded-md py-3 hover:bg-sunken hover:text-primary sm:px-2">
                  <span className="min-w-0 flex-auto basis-40 font-medium wrap-anywhere">{s.name}</span>
                  <span className="shrink-0 text-sm text-muted">
                    {inDays(daysUntil(s.exam_date!))} · {shortDate(s.exam_date!)}
                  </span>
                  <ChevronRight aria-hidden className="ml-auto size-4 text-muted" />
                </Link>
              </li>
            ))}
          </ul>
        </Margin>
      )}
      <SubjectDialog open={creating} onClose={() => setCreating(false)} onSaved={(s) => router.push(`/library/${s.id}`)} />
    </div>
  );
}
