"use client";

import { useQuery } from "@tanstack/react-query";
import { Bars } from "@/components/bars";
import { ConceptList } from "@/components/concept-list";
import { MixupList } from "@/components/mixup-list";
import { ErrorNotice, LinkButton, Margin, Skeleton } from "@/components/ui";
import { plural } from "@/lib/format";
import { forecastQuery, masteryQuery, mixupsQuery, progressQuery } from "@/lib/queries";
import { useTitle } from "@/lib/use-title";

const ENOUGH_RECALLS = 10;

export default function Progress() {
  useTitle("Progress");
  const { data, error, refetch } = useQuery(progressQuery);
  const mastery = useQuery(masteryQuery);
  const mixups = useQuery(mixupsQuery);
  const forecast = useQuery(forecastQuery);
  const failed = error ?? mastery.error ?? mixups.error ?? forecast.error;
  if (failed) {
    const retry = () => void Promise.all([refetch(), mastery.refetch(), mixups.refetch(), forecast.refetch()]);
    return <ErrorNotice onRetry={retry}>{failed.message}</ErrorNotice>;
  }
  if (!data || !mastery.data || !mixups.data || !forecast.data) return <Skeleton label="Loading progress" />;
  const planned = forecast.data.days.reduce((sum, d) => sum + d.cards, 0);
  const recent = data.reviews_by_day.reduce((sum, d) => sum + d.reviews, 0);
  return (
    <div className="space-y-10">
      <div>
        <h1 className="font-serif text-3xl font-semibold">Progress</h1>
        <p className="mt-1 text-muted">Everything here is counted from quizzes and reviews you have done.</p>
        <LinkButton href="/progress/week" className="mt-3">Weekly replay</LinkButton>
      </div>

      <Margin note="Concepts">
        <h2 className="font-semibold">What your quiz answers show</h2>
        <LinkButton href="/study?tool=forecast" className="mr-2">Forgetting forecast</LinkButton>
        <LinkButton href="/progress/map" className="my-3">Knowledge Map</LinkButton>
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
          <Bars days={data.reviews_by_day.map((d) => ({ day: d.day, count: d.reviews }))} describe={(n) => plural(n, "review")} />
        ) : (
          <div className="mt-2">
            <p className="mb-4 text-muted">Your first review will show up here.</p>
            <LinkButton href="/review">Review flashcards</LinkButton>
          </div>
        )}
      </Margin>

      {planned + forecast.data.later > 0 && (
        <Margin note="Coming up">
          <h2 className="font-semibold">{plural(planned, "flashcard")} due in the next two weeks</h2>
          <Bars days={forecast.data.days.map((d) => ({ day: d.day, count: d.cards }))} describe={(n) => plural(n, "flashcard")} />
          <p className="mt-2 max-w-prose text-sm text-muted">
            The first day includes everything that is due already. Cards you review come back too, so the real numbers will be higher.
            {forecast.data.later > 0 && ` ${plural(forecast.data.later, "more flashcard")} later.`}
          </p>
        </Margin>
      )}

      <Margin note="Recall">
        <h2 className="font-semibold">Remembered after a delay</h2>
        {data.recall_attempts >= ENOUGH_RECALLS ? (
          <p className="mt-1">
            <span className="text-3xl font-semibold tabular-nums">
              {Math.round((data.recall_successes / data.recall_attempts) * 100)}%
            </span>{" "}
            <span className="text-muted">
              of {data.recall_attempts} delayed reviews without a hint. This measures your flashcards, not mastery of a topic.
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
