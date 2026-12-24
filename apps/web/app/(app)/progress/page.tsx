"use client";

import { useQuery } from "@tanstack/react-query";
import { ConceptList } from "@/components/concept-list";
import { MixupList } from "@/components/mixup-list";
import { ErrorNotice, LinkButton, Margin, Skeleton } from "@/components/ui";
import { plural, shortDate } from "@/lib/format";
import { masteryQuery, mixupsQuery, progressQuery } from "@/lib/queries";

const ENOUGH_RECALLS = 10;

export default function Progress() {
  const { data, error, refetch } = useQuery(progressQuery);
  const mastery = useQuery(masteryQuery);
  const mixups = useQuery(mixupsQuery);
  const failed = error ?? mastery.error ?? mixups.error;
  if (failed) {
    const retry = () => void Promise.all([refetch(), mastery.refetch(), mixups.refetch()]);
    return <ErrorNotice onRetry={retry}>{failed.message}</ErrorNotice>;
  }
  if (!data || !mastery.data || !mixups.data) return <Skeleton label="Loading progress" />;
  const most = Math.max(1, ...data.reviews_by_day.map((d) => d.reviews));
  const recent = data.reviews_by_day.reduce((sum, d) => sum + d.reviews, 0);
  return (
    <div className="space-y-10">
      <div>
        <h1 className="font-serif text-3xl font-semibold">Progress</h1>
        <p className="mt-1 text-muted">Everything here is counted from quizzes and reviews you have done.</p>
      </div>

      <Margin note="Concepts">
        <h2 className="font-semibold">What your quiz answers show</h2>
        <ConceptList mastery={mastery.data} subjects={data.subjects} />
      </Margin>

      {!!mixups.data.length && (
        <Margin note="Mix-ups">
          <h2 className="font-semibold">Ideas worth checking</h2>
          <MixupList mixups={mixups.data} />
        </Margin>
      )}

      <Margin note="14 days">
        <h2 className="font-semibold">{plural(recent, "review")} in the last two weeks</h2>
        {recent ? (
          <ol className="mt-4 flex h-32 items-end gap-1">
            {data.reviews_by_day.map((d) => (
              <li key={d.day} className="flex h-full flex-1 flex-col justify-end text-center" title={`${shortDate(d.day)}: ${d.reviews}`}>
                <span className="sr-only">
                  {shortDate(d.day)}: {plural(d.reviews, "review")}
                </span>
                {d.reviews > 0 && (
                  <span aria-hidden className="text-xs text-muted tabular-nums">
                    {d.reviews}
                  </span>
                )}
                <span
                  aria-hidden
                  className={`block rounded-t-sm ${d.reviews ? "bg-primary" : "bg-border"}`}
                  style={{ height: d.reviews ? `${(d.reviews / most) * 70}%` : "2px" }}
                />
                <span aria-hidden className="mt-1 text-xs text-muted tabular-nums">
                  {Number(d.day.slice(8))}
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <div className="mt-2">
            <p className="mb-4 text-muted">Your first review will show up here.</p>
            <LinkButton href="/review">Review flashcards</LinkButton>
          </div>
        )}
      </Margin>

      <Margin note="Recall">
        <h2 className="font-semibold">Remembered after a delay</h2>
        {data.recall_attempts >= ENOUGH_RECALLS ? (
          <p className="mt-1">
            <span className="text-3xl font-semibold tabular-nums">
              {Math.round((data.recall_successes / data.recall_attempts) * 100)}%
            </span>{" "}
            <span className="text-muted">
              of {data.recall_attempts} delayed reviews. This measures your flashcards, not mastery of a topic.
            </span>
          </p>
        ) : (
          <p className="mt-1 text-muted">
            Not enough evidence yet. This appears after {ENOUGH_RECALLS} delayed reviews, and you have {data.recall_attempts}.
          </p>
        )}
      </Margin>

      {!!data.subjects.length && (
        <Margin note="Subjects">
          <h2 className="mb-2 font-semibold">Flashcards by subject</h2>
          <table className="w-full text-left text-sm">
            <thead className="text-muted">
              <tr>
                <th className="py-2 pr-2 font-medium">Subject</th>
                <th className="px-2 py-2 text-right font-medium">Cards</th>
                <th className="px-2 py-2 text-right font-medium">New</th>
                <th className="py-2 pl-2 text-right font-medium">Due</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {data.subjects.map((s) => (
                <tr key={s.subject_id} className="border-t border-border">
                  <th scope="row" className="py-3 pr-2 font-medium break-words">
                    {s.name}
                  </th>
                  <td className="px-2 text-right">{s.cards}</td>
                  <td className="px-2 text-right">{s.never_reviewed}</td>
                  <td className="pl-2 text-right">{s.due}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Margin>
      )}
    </div>
  );
}
