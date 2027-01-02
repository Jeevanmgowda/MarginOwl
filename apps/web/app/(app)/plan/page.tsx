"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { TaskAction, taskReason, taskTitle, topicName, useChangeTopic, useDone } from "@/components/plan-task";
import { useSaveProfile } from "@/components/profile-form";
import { Button, Dialog, ErrorNotice, Field, LinkButton, Margin, Skeleton } from "@/components/ui";
import { api, unwrap, type Me, type Plan, type PlanDay, type PlanTopic } from "@/lib/api";
import { plural, weekday, weekdayName } from "@/lib/format";
import { meQuery, planQuery } from "@/lib/queries";
import { useTitle } from "@/lib/use-title";

const linkClass = "inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4";

function DailyMinutes({ me, onSaved }: { me: Me; onSaved?: () => void }) {
  const save = useSaveProfile(onSaved);
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({ ...me, daily_minutes: Number(new FormData(e.currentTarget).get("minutes")) });
      }}
    >
      <Field label="Minutes a day">
        <input
          name="minutes"
          type="number"
          inputMode="numeric"
          min={5}
          max={1440}
          required
          defaultValue={me.daily_minutes ?? ""}
          className="control"
        />
      </Field>
      <Button type="submit" variant="primary" busy={save.isPending}>
        {me.daily_minutes ? "Save" : "Make my plan"}
      </Button>
      {save.error && <ErrorNotice>{save.error.message}</ErrorNotice>}
    </form>
  );
}

function DayDialog({ day, normal, onClose }: { day: PlanDay; normal: number; onClose: () => void }) {
  const save = useMutation({
    mutationFn: ({ minutes, every_week }: { minutes: number | null; every_week: boolean }) =>
      unwrap(api.PUT("/api/v1/plan/days/{day}", { params: { path: { day: day.day } }, body: { minutes, every_week } })),
    onSuccess: onClose,
  });
  return (
    <Dialog open onClose={onClose} title={`Time on ${weekday(day.day)}`} description="Enter 0 for a day off.">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          save.mutate({ minutes: Number(form.get("minutes")), every_week: form.get("repeat") === "week" });
        }}
      >
        <Field label="Minutes">
          <input name="minutes" type="number" inputMode="numeric" min={0} max={1440} required defaultValue={day.minutes} className="control" />
        </Field>
        <Field label="Use this for">
          <select name="repeat" className="control">
            <option value="day">Only {weekday(day.day)}</option>
            <option value="week">Every {weekdayName(day.day)}</option>
          </select>
        </Field>
        {save.error && <ErrorNotice>{save.error.message}</ErrorNotice>}
        <div className="flex flex-wrap justify-end gap-2">
          {day.minutes !== day.usual ? (
            <Button busy={save.isPending} onClick={() => save.mutate({ minutes: null, every_week: false })}>
              Use the usual {day.usual}
            </Button>
          ) : (
            day.usual !== normal && (
              <Button busy={save.isPending} onClick={() => save.mutate({ minutes: null, every_week: true })}>
                Use {normal} every {weekdayName(day.day)}
              </Button>
            )
          )}
          <Button type="submit" variant="primary" busy={save.isPending}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function TopicDialog({ topic, today, onClose }: { topic: PlanTopic; today: string; onClose: () => void }) {
  const change = useChangeTopic(onClose);
  return (
    <Dialog open onClose={onClose} title={topicName(topic)} description={topic.subject}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          change.mutate({
            topic,
            importance: form.get("importance") as PlanTopic["importance"],
            moved_to: String(form.get("moved_to")) || null,
          });
        }}
      >
        <Field label="Importance">
          <select name="importance" defaultValue={topic.importance} className="control">
            <option value="high">High</option>
            <option value="normal">Normal</option>
            <option value="low">Low</option>
            <option value="skip">Leave it out of my plan</option>
          </select>
        </Field>
        <Field label="Move to a day (optional)" hint="It gets time first on that day. Leave this empty to let the plan decide.">
          <input name="moved_to" type="date" min={today} defaultValue={topic.moved_to ?? ""} className="control" />
        </Field>
        {change.error && <ErrorNotice>{change.error.message}</ErrorNotice>}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" busy={change.isPending}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const Pages = ({ topic: t }: { topic: PlanTopic }) => (
  <Link href={`/read/${t.resource_id}?page=${t.first_page}`} className={linkClass}>
    {t.first_page === t.last_page ? `Page ${t.first_page}` : `Pages ${t.first_page} to ${t.last_page}`}
    <span className="sr-only"> of {t.resource_title}</span>
  </Link>
);

const REASONS: { reason: Plan["left_out"][number]["reason"]; title: string; note: (minutes: number) => string }[] = [
  {
    reason: "no_room",
    title: "Will not fit before the exam",
    note: (m) => `These need about ${m} more minutes. Add time to a day, or leave something out.`,
  },
  {
    reason: "quiz_limit",
    title: "Too many quizzes before the exam",
    note: () => "The daily quiz limit keeps these out, so more time would not help. Read their pages, or leave something out.",
  },
  { reason: "moved_past_exam", title: "Moved past the exam", note: () => "You moved these to a day after their exam. Choose an earlier one." },
  { reason: "later", title: "After these days", note: () => "These follow later. Raise the importance or choose a day to do one sooner." },
  { reason: "exam_passed", title: "Exam is today or has passed", note: () => "Change the exam date of the subject to plan these again." },
  { reason: "skipped", title: "Left out by you", note: () => "Change the importance to bring one back." },
];

export default function PlanPage() {
  useTitle("Study plan");
  const plan = useQuery(planQuery);
  const me = useQuery(meQuery);
  const today = plan.data?.days[0]?.day;
  const done = useDone(today);
  const [usual, setUsual] = useState(false);
  const [day, setDay] = useState<PlanDay | null>(null);
  const [topic, setTopic] = useState<PlanTopic | null>(null);

  const error = plan.error ?? me.error;
  if (error) return <ErrorNotice onRetry={() => void Promise.all([plan.refetch(), me.refetch()])}>{error.message}</ErrorNotice>;
  if (!plan.data || !me.data) return <Skeleton label="Loading your plan" />;
  const { minutes, days, left_out, shortest, pace } = plan.data;

  if (minutes === null || !today) {
    return (
      <>
        <h1 className="font-serif text-3xl font-semibold">Study plan</h1>
        <LinkButton href="/study?tool=emergency">Emergency revision</LinkButton>
        <p className="mt-2 mb-6 max-w-prose text-muted">
          How long do you want to study on a normal day? The plan never goes over it, and you can change single days later.
        </p>
        <DailyMinutes me={me.data} />
      </>
    );
  }

  const changeButton = (t: PlanTopic) => (
    <button type="button" onClick={() => setTopic(t)} className={linkClass}>
      Change<span className="sr-only"> {topicName(t)}</span>
    </button>
  );
  const urgent = (reason: string) => ["no_room", "quiz_limit", "moved_past_exam"].includes(reason);
  const leftOut = (wanted: (reason: string) => boolean): ReactNode =>
    REASONS.filter((r) => wanted(r.reason)).map(({ reason, title, note }) => {
      const items = left_out.filter((x) => x.reason === reason);
      return (
        !!items.length && (
          <Margin key={reason} note={urgent(reason) ? "Attention" : reason === "later" ? "Later" : "Not planned"}>
            <h2 className="font-semibold">{title}</h2>
            <p className="mt-1 max-w-prose text-muted">{note(items.reduce((sum, x) => sum + x.minutes, 0))}</p>
            <details>
            <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">Show {plural(items.length, "topic")}</summary>
            <ul className="divide-y divide-border">
              {items.map(({ topic: t }) => (
                <li key={t.resource_id + t.chapter} className="flex flex-wrap items-center justify-between gap-x-4 py-1">
                  <span className="min-w-0 break-words">
                    {topicName(t)} <span className="text-sm text-muted">· {t.subject}</span>
                  </span>
                  {reason === "exam_passed" ? (
                    <Link href={`/library/${t.subject_id}`} className={linkClass}>
                      Open subject<span className="sr-only"> {t.subject}</span>
                    </Link>
                  ) : (
                    changeButton(t)
                  )}
                </li>
              ))}
            </ul>
            </details>
          </Margin>
        )
      );
    });
  const planned = days.some((d) => d.tasks.length);

  return (
    <div className="space-y-10">
      <div>
        <h1 className="font-serif text-3xl font-semibold">Study plan</h1>
        <LinkButton href="/study?tool=emergency">Emergency revision</LinkButton>
        <p className="mt-2 max-w-prose text-muted">
          Worked out from your exams, quiz answers and due flashcards. It changes as you study.{" "}
          {pace.cards_measured || pace.questions_measured || pace.pages_measured
            ? `Times use your own pace: ${[
                pace.cards_measured && `${pace.card_seconds} seconds for a flashcard`,
                pace.questions_measured && `${plural(pace.question_minutes, "minute")} for a question`,
                pace.pages_measured && `${pace.page_seconds} seconds for a page`,
              ]
                .filter(Boolean)
                .join(", ")}.`
            : "Times are rough estimates until you have read, reviewed and answered more."}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-3">
          <span className="tabular-nums">{minutes} minutes on a normal day</span>
          <button type="button" onClick={() => setUsual(true)} className={linkClass}>
            Change<span className="sr-only"> minutes on a normal day</span>
          </button>
        </p>
        <div className="mt-2">{done.notice}</div>
      </div>

      {leftOut(urgent)}

      {!planned && !left_out.length && (
        <div>
          <p className="mb-4 max-w-prose text-muted">
            There is nothing to plan for the next seven days. Topics come from your documents, and reviews from your flashcards.
          </p>
          <LinkButton href="/library">Go to library</LinkButton>
        </div>
      )}
      {left_out.some((x) => x.reason === "later") && days.every((d) => d.minutes < shortest) && (
        <p className="rounded-md bg-sunken p-3 text-sm">
          A topic needs a day with at least {shortest} minutes, so none of yours are planned.
        </p>
      )}

      {days.map((d, n) => (
        <Margin key={d.day} note={n === 0 ? "Today" : weekday(d.day)}>
          <div className="-mt-2.5 flex flex-wrap items-center justify-between gap-x-4">
            <h2 className="font-semibold tabular-nums">
              <span className="sr-only">{n === 0 ? "Today" : weekday(d.day)}: </span>
              {d.minutes === 0
                ? "Day off"
                : d.tasks.length
                  ? `About ${d.tasks.reduce((sum, t) => sum + t.minutes, 0)} of ${d.minutes} minutes planned`
                  : d.used
                    ? "Nothing more to do"
                    : "Nothing planned"}
            </h2>
            <button type="button" onClick={() => setDay(d)} className={linkClass}>
              Change time<span className="sr-only"> on {weekday(d.day)}</span>
            </button>
          </div>
          {!!d.used && <p className="text-sm text-muted tabular-nums">You have studied for about {d.used} minutes today.</p>}
          {!!d.tasks.length && (
            <ul className="divide-y divide-border">
              {d.tasks.map((task, i) => (
                <li key={task.topic ? task.topic.resource_id + task.topic.chapter : "cards"} className="py-3">
                  <div className="flex items-baseline justify-between gap-4">
                    <h3 className="min-w-0 font-medium break-words">{taskTitle(task)}</h3>
                    <span className="shrink-0 text-sm text-muted tabular-nums">{task.minutes} min</span>
                  </div>
                  {task.topic && <p className="text-sm break-words text-muted">{task.topic.subject}</p>}
                  <p className="mt-1 max-w-prose text-sm text-muted">{taskReason(task, d.day)}</p>
                  {n === 0 && i === 0 && (
                    <div className="mt-3">
                      <TaskAction task={task} done={done} />
                    </div>
                  )}
                  {task.topic && (
                    <div className="mt-1 flex flex-wrap gap-x-5">
                      <Pages topic={task.topic} />
                      {changeButton(task.topic)}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Margin>
      ))}

      {leftOut((reason) => !urgent(reason))}

      <Dialog open={usual} onClose={() => setUsual(false)} title="Time on a normal day">
        <DailyMinutes me={me.data} onSaved={() => setUsual(false)} />
      </Dialog>
      {day && <DayDialog day={day} normal={minutes} onClose={() => setDay(null)} />}
      {topic && <TopicDialog topic={topic} today={today} onClose={() => setTopic(null)} />}
    </div>
  );
}
