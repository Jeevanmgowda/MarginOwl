"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { ErrorNotice, LinkButton, Margin, Skeleton } from "@/components/ui";
import type { Schemas } from "@marginowl/api-client";
import { plural, shortDate } from "@/lib/format";
import { weekQuery } from "@/lib/queries";
import { useTitle } from "@/lib/use-title";

type Counts = Schemas["WeekCounts"];
const share = (right: number, all: number) => (all ? `${right} of ${all}` : "–");
const ROWS: [string, (c: Counts) => string | number][] = [
  ["Minutes read", (c) => c.reading_minutes],
  ["Flashcards reviewed", (c) => c.reviews],
  ["Remembered after a delay", (c) => share(c.recall_successes, c.recall_attempts)],
  ["Flashcards added", (c) => c.cards_added],
  ["Quizzes finished", (c) => c.quizzes],
  ["Right on the first try", (c) => share(c.correct, c.answered)],
];
const FIRST_WEEK = "2019-12-30"; // Monday of the week containing 2020-01-01
const shift = (day: string, days: number) => new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);
const link = "inline-flex min-h-11 min-w-0 items-center py-1 wrap-anywhere text-primary underline underline-offset-4";

function Week() {
  useTitle("Weekly replay");
  const start = useSearchParams().get("start");
  const { data, error, refetch } = useQuery(weekQuery(start));
  if (error) return <ErrorNotice onRetry={() => void refetch()}>{error.message}</ErrorNotice>;
  if (!data) return <Skeleton label="Loading the week" />;
  const { counts, before, reading, concepts, missed, mixups, weak, due } = data;
  const nothing = Object.values(counts).every((n) => !n) && !reading.length;
  const open = mixups.length + weak.length + due;
  const previous = shift(data.start, -7);
  return (
    <div className="space-y-10">
      <div>
        <Link href="/progress" className={link}>
          Progress
        </Link>
        <h1 className="font-serif text-3xl font-semibold">{data.is_now ? "This week" : "Weekly replay"}</h1>
        <p className="mt-1 text-muted">
          {shortDate(data.start)} to {shortDate(data.end)}. Counted from what you did, without AI.
        </p>
        <div className="mt-4 flex flex-wrap gap-2 [&>a]:px-3">
          {previous >= FIRST_WEEK && <LinkButton href={`/progress/week?start=${previous}`}>Week before</LinkButton>}
          {!data.is_now && <LinkButton href={`/progress/week?start=${shift(data.start, 7)}`}>Week after</LinkButton>}
          {!data.is_now && <LinkButton variant="ghost" href="/progress/week">Back to this week</LinkButton>}
        </div>
      </div>

      <Margin note="Numbers">
        {nothing && <p className="mb-3">Nothing was recorded in this week.</p>}
        <table className="w-full table-fixed text-left text-sm wrap-anywhere tabular-nums">
          <caption className="sr-only">Study activity compared with the previous week</caption>
          <colgroup><col className="w-[46%]" /><col className="bg-primary-soft" /><col /></colgroup>
          <thead className="text-muted">
            <tr>
              <th className="py-2 pr-2 font-medium">
                <span className="sr-only">What</span>
              </th>
              <th className="px-2 py-2 text-right font-semibold text-text">{data.is_now ? "This week" : "That week"}</th>
              <th className="py-2 pl-2 text-right font-medium">Week before</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map(([name, value]) => (
              <tr key={name} className="border-t border-border">
                <th scope="row" className="py-3 pr-2 font-medium">
                  {name}
                </th>
                <td className="px-2 text-right font-semibold">{value(counts)}</td>
                <td className="pl-2 text-right text-muted">{value(before)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-sm text-muted">Reading is counted while a page is open and you are active. Time read offline is missing.</p>
      </Margin>

      {!!reading.length && (
        <Margin note="Reading">
          <h2 className="font-semibold">What you read</h2>
          <ul className="divide-y divide-border">
            {reading.map((r) => (
              <li key={r.resource_id} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2">
                <Link href={`/read/${r.resource_id}`} className={link}>
                  {r.title}
                </Link>
                <span className="text-sm text-muted tabular-nums">
                  {plural(r.pages, "page")} · {r.minutes ? plural(r.minutes, "minute") : "under a minute"}
                </span>
              </li>
            ))}
          </ul>
        </Margin>
      )}

      {!!concepts.length && (
        <Margin note="Concepts">
          <h2 className="font-semibold">What you were asked about</h2>
          <ul className="divide-y divide-border">
            {concepts.map((c) => (
              <li key={c.id} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2">
                <Link href={`/progress/concepts/${c.id}`} className={link}>
                  {c.name}
                </Link>
                <span className="text-sm text-muted tabular-nums">
                  {c.correct} of {c.answered} right
                </span>
              </li>
            ))}
          </ul>
          {!!missed.length && (
            <>
              <h3 className="mt-5 font-semibold">Questions you missed</h3>
              <ul className="list-disc pl-5">
                {missed.map((m, i) => (
                  <li key={i}>
                    <Link href={`/quizzes/${m.quiz_id}?attempt=${m.attempt_id}`} className={link}>
                      {m.prompt}
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Margin>
      )}

      <Margin note="Still open">
        <h2 className="font-semibold">As of now</h2>
        {!open && <p className="mt-1 text-muted">No mix-ups, no weak concepts and no due flashcards.</p>}
        {!!due && (
          <p>
            <Link href="/review" className={link}>
              {plural(due, "flashcard")} to review
            </Link>
          </p>
        )}
        {!!mixups.length && (
          <>
            <h3 className="mt-3 text-sm font-medium">Mix-ups to check</h3>
            {mixups.map((g) => (
              <p key={g.id}>
                <Link href={`/progress/mixups/${g.id}`} className={link}>
                  {g.concept}
                </Link>
              </p>
            ))}
          </>
        )}
        {!!weak.length && (
          <>
            <h3 className="mt-3 text-sm font-medium">Concepts to go over</h3>
            {weak.map((g) => (
              <p key={g.id}>
                <Link href={`/progress/concepts/${g.id}`} className={link}>
                  {g.concept}
                </Link>
              </p>
            ))}
          </>
        )}
      </Margin>
    </div>
  );
}

export default function WeekPage() {
  return (
    <Suspense fallback={<Skeleton label="Loading the week" />}>
      <Week />
    </Suspense>
  );
}
