"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { CardPicture } from "@/components/card-picture";
import { Markdown } from "@/components/markdown";
import { useOnline } from "@/components/offline";
import { WebSource } from "@/components/web-source";
import { Button, ErrorNotice, LinkButton, Skeleton } from "@/components/ui";
import type { DueCard } from "@/lib/api";
import { fillBlanks, hideBlanks, shuffle } from "@/lib/cards";
import { interval, plural } from "@/lib/format";
import { dueCards, localCounts, rate, repeatCards } from "@/lib/offline";
import { deckDueQuery, dueQuery } from "@/lib/queries";
import { RATINGS } from "@/lib/ratings";
import { useTitle } from "@/lib/use-title";

type Session = { cards: (DueCard & { options: string[] })[]; remaining: number; nextDueAt: string | null; loadedAt: number; offline?: boolean };

export default function ReviewPage() {
  return (
    <Suspense fallback={<Skeleton label="Loading flashcards" />}>
      <Review />
    </Suspense>
  );
}

function Review() {
  useTitle("Review flashcards");
  const deckId = useSearchParams().get("deck");
  const queryClient = useQueryClient();
  const online = useOnline();
  const { data: local } = useQuery({ queryKey: ["local"], queryFn: localCounts });
  const [session, setSession] = useState<Session | null>(null);
  const [index, setIndex] = useState(0);
  const [reviewed, setReviewed] = useState(0);
  const [shown, setShown] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [hinted, setHinted] = useState(false);
  // One id per time a card is shown. Retrying a failed save reuses it, so a review can never count twice.
  const operation = useRef({ id: "", startedAt: 0 });
  const answer = useRef<HTMLDivElement>(null);

  // The session is a snapshot. Refetching during a review would reshuffle the cards under the student.
  const load = useMutation({
    meta: { review: true },
    mutationFn: (repeat: true | void) => repeat ? repeatCards(deckId) :
      dueCards(deckId, () =>
        deckId
          ? queryClient.fetchQuery({ ...deckDueQuery(deckId), staleTime: 0 })
          : queryClient.fetchQuery({ ...dueQuery, staleTime: 0 }),
      ),
    onSuccess: (due) => {
      const cards = due.cards.map((c) => ({
        ...c,
        options: c.kind === "multiple_choice" ? shuffle([c.back, ...c.choices]) : [],
      }));
      setSession({ cards, remaining: due.total, nextDueAt: due.next_due_at, loadedAt: Date.now(), offline: due.offline });
      setIndex(0);
      setShown(false);
      setPicked(null);
      setHinted(false);
      operation.current = { id: crypto.randomUUID(), startedAt: Date.now() };
    },
  });
  const { mutate: loadCards } = load;
  useEffect(() => loadCards(), [loadCards]);

  const card = session?.cards[index];
  const save = useMutation({
    meta: { review: true },
    mutationFn: (rating: number) =>
      rate({
        operation_id: operation.current.id,
        card_id: card!.id,
        rating,
        duration_ms: Math.min(Date.now() - operation.current.startedAt, 86_400_000),
        hint_used: hinted,
      }),
    onSuccess: () => {
      operation.current = { id: crypto.randomUUID(), startedAt: Date.now() };
      setReviewed((n) => n + 1);
      setShown(false);
      setPicked(null);
      setHinted(false);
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
          {session.offline
            ? `No more saved cards are due.${online ? "" : " Connect to get your next cards."}`
            : wait !== null
            ? `Your next flashcard ${deckId ? "in this deck " : ""}is due in ${interval(wait)}.`
            : "Make a flashcard from an answer or a passage, and it will appear here."}
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          {session.offline && !online && !!local?.waiting && (
            <Button busy={load.isPending} onClick={() => loadCards(true)}>Review saved cards again</Button>
          )}
          {session.offline && online && (
            <Button variant="primary" busy={load.isPending} onClick={() => loadCards()}>
              Load next cards
            </Button>
          )}
          <LinkButton href="/" variant={session.offline && online ? undefined : "primary"}>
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
      <div className="min-h-56 rounded-xl border border-border border-l-4 border-l-rule bg-surface p-5 sm:p-8">
        <Markdown>{card.kind === "cloze" ? hideBlanks(card.front) : card.front}</Markdown>
        {card.picture && <CardPicture key={card.id} picture={card.picture} shown={shown} />}
        {!!card.options.length && !shown && (
          <div role="group" aria-label="Choices" className="mt-5 grid gap-2">
            {card.options.map((option) => (
              <button
                key={option}
                type="button"
                aria-label={option} // rendered maths alone gives a button no name
                onClick={() => {
                  setPicked(option);
                  reveal();
                }}
                className="min-h-11 rounded-md border border-strong px-4 py-2 text-left transition-colors duration-150 hover:bg-sunken"
              >
                <Markdown>{option}</Markdown>
              </button>
            ))}
          </div>
        )}
        {card.hint && !shown && (
          <div className="mt-5" role="status">
            {hinted ? (
              <p className="border-l-2 border-rule pl-3 break-words">{card.hint}</p>
            ) : (
              <Button onClick={() => setHinted(true)}>Show hint</Button>
            )}
          </div>
        )}
        {shown && (
          <div ref={answer} tabIndex={-1} role="group" aria-label="Answer" className="owl-answer mt-6 border-t border-border pt-6 outline-none">
            {picked !== null && (
              <p className="mb-3 text-sm font-medium">
                {picked === card.back ? "You chose the correct answer." : "Not this time. You chose:"}
              </p>
            )}
            {picked !== null && picked !== card.back && (
              <div className="mb-4 text-muted">
                <Markdown>{picked}</Markdown>
                <p className="mt-4 text-sm font-medium text-text">Correct answer:</p>
              </div>
            )}
            {card.kind === "cloze" && <Markdown>{fillBlanks(card.front)}</Markdown>}
            {card.back && (
              <div className={card.kind === "cloze" ? "mt-4" : ""}>
                <Markdown>{card.back}</Markdown>
              </div>
            )}
            {card.source_url && (
              <p className="mt-5 text-sm text-muted">
                Source: <WebSource url={card.source_url} title={card.source_title} />
              </p>
            )}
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
                className="min-h-14 flex-col gap-0! px-1!"
                aria-keyshortcuts={String(value)}
              >
                {label}
                {card.next_intervals[value] !== undefined && (
                  <span className="text-xs font-normal text-muted">{interval(card.next_intervals[value])}</span>
                )}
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
