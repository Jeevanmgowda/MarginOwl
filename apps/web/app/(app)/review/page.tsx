"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Markdown } from "@/components/markdown";
import { Button, ErrorNotice, LinkButton, Skeleton } from "@/components/ui";
import { api, unwrap, type DueCard } from "@/lib/api";
import { interval, plural } from "@/lib/format";
import { dueQuery } from "@/lib/queries";

const RATINGS = [
  { value: 1, label: "Again" },
  { value: 2, label: "Hard" },
  { value: 3, label: "Good" },
  { value: 4, label: "Easy" },
] as const;

type Session = { cards: DueCard[]; remaining: number; nextDueAt: string | null; loadedAt: number };

export default function Review() {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);
  const [index, setIndex] = useState(0);
  const [reviewed, setReviewed] = useState(0);
  const [shown, setShown] = useState(false);
  // One id per time a card is shown. Retrying a failed save reuses it, so a review can never count twice.
  const operation = useRef({ id: "", startedAt: 0 });
  const answer = useRef<HTMLDivElement>(null);

  // The session is a snapshot. Refetching during a review would reshuffle the cards under the student.
  const load = useMutation({
    mutationFn: () => queryClient.fetchQuery({ ...dueQuery, staleTime: 0 }),
    onSuccess: (due) => {
      setSession({ cards: due.cards, remaining: due.total, nextDueAt: due.next_due_at, loadedAt: Date.now() });
      setIndex(0);
      setShown(false);
      operation.current = { id: crypto.randomUUID(), startedAt: Date.now() };
    },
  });
  const { mutate: loadCards } = load;
  useEffect(() => loadCards(), [loadCards]);

  const card = session?.cards[index];
  const save = useMutation({
    mutationFn: (rating: number) =>
      unwrap(
        api.POST("/api/v1/reviews", {
          body: {
            operation_id: operation.current.id,
            card_id: card!.id,
            rating,
            duration_ms: Math.min(Date.now() - operation.current.startedAt, 86_400_000),
          },
        }),
      ),
    onSuccess: () => {
      operation.current = { id: crypto.randomUUID(), startedAt: Date.now() };
      setReviewed((n) => n + 1);
      setShown(false);
      if (index + 1 < session!.cards.length) setIndex(index + 1);
      else loadCards(); // the next batch, or the end of the session
    },
  });

  const reveal = () => {
    setShown(true);
    requestAnimationFrame(() => answer.current?.focus());
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!card || save.isPending || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.target as HTMLElement).closest("button, a, input, textarea, select, [role=menu]") && !/^[1-4]$/.test(e.key)) return;
      if (!shown && (e.key === " " || e.key === "Enter")) {
        e.preventDefault();
        reveal();
      } else if (shown && /^[1-4]$/.test(e.key)) save.mutate(Number(e.key));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (load.error) return <ErrorNotice onRetry={() => loadCards()}>{load.error.message}</ErrorNotice>;
  if (!session || (load.isPending && !card)) return <Skeleton label="Loading flashcards" />;

  if (!card) {
    const wait = session.nextDueAt ? (Date.parse(session.nextDueAt) - session.loadedAt) / 1000 : null;
    return (
      <div className="border-l-2 border-rule pl-5" role="status">
        <h1 className="font-serif text-3xl font-semibold">
          {reviewed ? `${plural(reviewed, "review")} done` : "Nothing is due"}
        </h1>
        <p className="mt-2 text-muted">
          {wait !== null
            ? `Your next flashcard is due in ${interval(wait)}.`
            : "Make a flashcard from an answer or a passage, and it will appear here."}
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          <LinkButton href="/" variant="primary">
            Back to today
          </LinkButton>
          <LinkButton href="/progress">See progress</LinkButton>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-2xl flex-col">
      <h1 className="sr-only">Review flashcards</h1>
      <p className="mb-4 text-sm text-muted tabular-nums">{plural(session.remaining - index, "card")} left</p>
      <div className="min-h-56 rounded-md border border-border bg-surface p-5 sm:p-8">
        <Markdown>{card.front}</Markdown>
        {shown && (
          <div ref={answer} tabIndex={-1} role="group" aria-label="Answer" className="mt-6 border-t border-border pt-6 outline-none">
            <Markdown>{card.back}</Markdown>
            {card.source_page && (
              <p className="mt-5 text-sm text-muted">
                Source:{" "}
                {card.source_resource_id ? (
                  <Link
                    href={`/read/${card.source_resource_id}?page=${card.source_page}&card=${card.id}`}
                    className="text-accent underline underline-offset-4"
                  >
                    {card.source_title}, page {card.source_page}
                  </Link>
                ) : (
                  `${card.source_title}, page ${card.source_page} (document deleted)`
                )}
              </p>
            )}
          </div>
        )}
      </div>
      {save.error && (
        <div className="mt-4">
          <ErrorNotice onRetry={() => save.mutate(save.variables)}>{save.error.message}</ErrorNotice>
        </div>
      )}
      <div className="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] mt-4 bg-background py-3 md:bottom-0">
        {shown ? (
          <div role="group" aria-label="How well did you remember?" className="grid grid-cols-4 gap-2">
            {RATINGS.map(({ value, label }) => (
              <Button
                key={value}
                disabled={save.isPending}
                onClick={() => save.mutate(value)}
                className="min-h-14 flex-col gap-0! px-1"
                aria-keyshortcuts={String(value)}
              >
                {label}
                <span className="text-xs font-normal text-muted">{interval(card.next_intervals[String(value)] ?? 0)}</span>
              </Button>
            ))}
          </div>
        ) : (
          <Button variant="primary" className="min-h-14 w-full" onClick={reveal} aria-keyshortcuts="Space">
            Show answer
          </Button>
        )}
        <p className="mt-2 hidden text-center text-sm text-muted md:block">
          {shown ? "Press 1 to 4 to rate" : "Recall the answer first, then press Space"}
        </p>
      </div>
    </div>
  );
}
