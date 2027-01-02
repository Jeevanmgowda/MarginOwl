"use client";

import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap, type PlanTask, type PlanTopic } from "@/lib/api";
import { daysUntil, inDays, plural, weekday } from "@/lib/format";
import { followUp } from "@/lib/queries";
import { MakeQuiz } from "./make-quiz";
import { Button, ErrorNotice, LinkButton } from "./ui";

export const topicName = (t: PlanTopic) => t.chapter || t.resource_title.replace(/\.(pdf|docx|pptx)$/i, "");

export function taskTitle({ kind, cards, topic }: PlanTask) {
  if (!topic) return `Review ${plural(cards, "flashcard")}`;
  const name = topicName(topic);
  if (kind === "check") return `Check ${name} again`;
  if (kind === "study") return `Go over ${name} again`;
  return kind === "read" ? `Read ${name}` : `Test yourself on ${name}`;
}

/** Why this task is here. A check never names the wrong idea, because that would show which answers to avoid. */
export function taskReason({ kind, topic: t, quiz_id }: PlanTask, day: string) {
  if (!t) return "Cards fade on a schedule, so due ones come first.";
  const score = `${t.correct} of ${plural(t.answered, "answer")} right so far.`;
  const why = {
    review: "",
    check: "You may have mixed something up here. New questions show whether it is still there.",
    study: `${score} Read it again, then take a quiz.`,
    read: "Quizzes need AI, which is not set up, so this is for reading.",
    test: t.answered ? `${score} New questions show what stayed with you.` : "No answers yet. A short quiz shows what you already know.",
  }[kind];
  return [
    why,
    quiz_id && "You already have a quiz for it.",
    t.exam_date && `Exam ${inDays(daysUntil(t.exam_date)).toLowerCase()}.`,
    !!t.first_for.length && `${t.first_for.slice(0, 2).join(" and ")} ${t.first_for.length === 1 ? "builds" : "build"} on this.`,
    t.importance === "high" && "You marked it as important.",
    t.moved_to === day && "You moved it to this day.",
    t.moved_to && t.moved_to !== day && `It did not fit on ${weekday(t.moved_to)}, the day you chose.`,
  ]
    .filter(Boolean)
    .join(" ");
}

type Choices = Pick<PlanTopic, "importance" | "moved_to" | "done_on">;

export function useChangeTopic(onSaved?: () => void) {
  return useMutation({
    mutationFn: ({ topic, ...choices }: { topic: PlanTopic } & Partial<Choices>) =>
      unwrap(
        api.PUT("/api/v1/plan/topics", {
          body: {
            resource_id: topic.resource_id,
            chapter: topic.chapter,
            importance: topic.importance,
            moved_to: topic.moved_to,
            done_on: topic.done_on,
            ...choices,
          },
        }),
      ),
    onSuccess: onSaved,
  });
}

/** Marking a reading session as done, with a way back. The notice outlives the task, which leaves the plan. */
export function useDone(today?: string) {
  const change = useChangeTopic();
  const [done, setDone] = useState<PlanTopic | null>(null);
  return {
    busy: change.isPending,
    mark: (topic: PlanTopic) => change.mutate({ topic, done_on: today }, { onSuccess: () => setDone(topic) }),
    notice: (
      <>
        <div role="status" className="flex flex-wrap items-center gap-3 text-sm empty:hidden">
          {done && (
            <>
              <span>{topicName(done)} is done. It comes back in a week.</span>
              <Button busy={change.isPending} onClick={() => change.mutate({ topic: done }, { onSuccess: () => setDone(null) })}>
                Undo
              </Button>
            </>
          )}
        </div>
        {change.error && <ErrorNotice>{change.error.message}</ErrorNotice>}
      </>
    ),
  };
}

export function TaskAction({ task, done }: { task: PlanTask; done: ReturnType<typeof useDone> }) {
  const { kind, topic, misconception_id, quiz_id, questions } = task;
  if (!topic) {
    return (
      <LinkButton href="/review" variant="primary">
        Start review
      </LinkButton>
    );
  }
  if (kind === "read") {
    return (
      <div className="flex flex-wrap gap-2">
        <LinkButton href={`/read/${topic.resource_id}?page=${topic.first_page}`} variant="primary">
          Open page {topic.first_page}
        </LinkButton>
        <Button busy={done.busy} onClick={() => done.mark(topic)}>
          Mark as done
        </Button>
      </div>
    );
  }
  if (quiz_id) {
    return (
      <LinkButton href={`/quizzes/${quiz_id}`} variant="primary">
        Take the quiz
      </LinkButton>
    );
  }
  return misconception_id ? (
    <MakeQuiz
      request={() => followUp(misconception_id)}
      label="Check with new questions"
      notCovered="The page behind this has no text to write questions from."
    />
  ) : (
    <MakeQuiz
      request={() =>
        unwrap(
          api.POST("/api/v1/quizzes", {
            body: {
              resource_id: topic.resource_id,
              scope: topic.chapter ? "chapter" : "resource",
              page_number: topic.first_page,
              topic: "",
              count: questions,
              kind: "multiple_choice",
            },
          }),
        )
      }
      label="Make a quiz"
      notCovered="These pages have no text to write questions from."
    />
  );
}
