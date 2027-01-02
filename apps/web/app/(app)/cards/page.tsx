"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { History, ImagePlus, Pencil, Plus, Sparkles, Trash2, Upload } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { CardDialog, type CardDraft } from "@/components/card-dialog";
import { CardHistory } from "@/components/card-history";
import { DeckList } from "@/components/deck-list";
import { ImportDialog } from "@/components/import-dialog";
import { PictureDialog, type PictureDraft } from "@/components/picture-dialog";
import { Button, ConfirmDelete, ErrorNotice, IconButton, LinkButton, Skeleton } from "@/components/ui";
import { WebSource } from "@/components/web-source";
import { api, unwrap, type Card } from "@/lib/api";
import { KINDS, plainFront } from "@/lib/cards";
import { plural } from "@/lib/format";
import { cardsQuery, decksQuery, dueQuery, subjectsQuery, suggestionsQuery } from "@/lib/queries";
import { useTitle } from "@/lib/use-title";

const STEP = 100; // drawing thousands of cards at once takes seconds on a phone

function Cards() {
  useTitle("Flashcards");
  const router = useRouter();
  const params = useSearchParams();
  const subjectId = params.get("subject") ?? "";
  const selectedCard = params.get("card");
  const deckId = params.get("deck") ?? "";
  const cards = useQuery(cardsQuery);
  const { data: subjects, isLoading: waitSubjects } = useQuery(subjectsQuery);
  const { data: due, isLoading: waitDue } = useQuery(dueQuery);
  const { data: decks, isLoading: waitDecks } = useQuery(decksQuery);
  const { data: suggestions, isLoading: waitSuggestions } = useQuery(suggestionsQuery);
  const [limit, setLimit] = useState(STEP);
  const [draft, setDraft] = useState<CardDraft | null>(null);
  const [picture, setPicture] = useState<PictureDraft | null>(null);
  const [editing, setEditing] = useState<Card | null>(null);
  const [deleting, setDeleting] = useState<Card | null>(null);
  const [history, setHistory] = useState<Card | null>(null);
  const [importing, setImporting] = useState(false);
  const remove = useMutation({
    mutationFn: () => unwrap(api.DELETE("/api/v1/cards/{card_id}", { params: { path: { card_id: deleting!.id } } })),
    onSuccess: () => setDeleting(null),
  });

  if (cards.error) return <ErrorNotice onRetry={() => void cards.refetch()}>{cards.error.message}</ErrorNotice>;
  // Each of these adds something above the list, which would push it down.
  if (waitSubjects || waitDue || waitDecks || waitSuggestions) {
    return (
      <>
        <h1 className="mb-6 font-serif text-3xl font-semibold">Flashcards</h1>
        <Skeleton label="Loading flashcards" />
      </>
    );
  }
  const shown = cards.data?.filter((c) => (!selectedCard || selectedCard === c.id) && (!subjectId || c.subject_id === subjectId) && (!deckId || c.deck_id === deckId));
  const deck = decks?.find((d) => d.id === deckId);
  const hrefFor = (deck: string) => {
    const query = new URLSearchParams({ ...(subjectId && { subject: subjectId }), ...(deck && { deck }) });
    return query.size ? `/cards?${query}` : "/cards";
  };
  const name = (id: string) => subjects?.find((s) => s.id === id)?.name;

  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-serif text-3xl font-semibold">Flashcards</h1>
        {selectedCard && <LinkButton href="/cards">Show all cards</LinkButton>}
        <div className="flex flex-wrap gap-2">
          {!!subjects?.some((s) => s.resource_count) && (
            <LinkButton href="/cards/suggest">
              <Sparkles aria-hidden className="size-4" />
              {suggestions?.length ? `Check ${plural(suggestions.length, "suggestion")}` : "Suggest flashcards"}
            </LinkButton>
          )}
          <Button disabled={!subjects?.length} onClick={() => setImporting(true)}>
            <Upload aria-hidden className="size-4" /> Import
          </Button>
          <Button disabled={!subjects?.length} onClick={() => setPicture({ subject_id: deck?.subject_id ?? (subjectId || undefined), deck_id: deck?.id })}>
            <ImagePlus aria-hidden className="size-4" /> Picture cards
          </Button>
          <Button disabled={!subjects?.length} onClick={() => setDraft({ subject_id: deck?.subject_id ?? (subjectId || undefined), deck_id: deck?.id, front: "", back: "" })}>
            <Plus aria-hidden className="size-4" /> New flashcard
          </Button>
          {!!due?.total && (
            <LinkButton href="/review" variant="primary">
              Review {due.total}
            </LinkButton>
          )}
        </div>
      </div>
      {subjects && subjects.length > 1 && (
        <select
          aria-label="Filter by subject"
          value={subjectId}
          onChange={(e) => router.replace(e.target.value ? `/cards?subject=${e.target.value}` : "/cards")}
          className="control mb-4 sm:w-64"
        >
          <option value="">All subjects</option>
          {subjects.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      )}
      {!!subjects?.length && (
        <DeckList
          subjects={subjects}
          subjectId={subjectId}
          selected={deckId}
          hrefFor={hrefFor}
          onDeleted={(id) => id === deckId && router.replace(hrefFor(""))}
        />
      )}
      {!shown && <Skeleton label="Loading flashcards" />}
      {shown?.length === 0 && (
        <p className="text-muted">
          {selectedCard
            ? cards.data?.some((c) => c.id === selectedCard)
              ? "This flashcard is hidden by the current filters."
              : "This flashcard is no longer available."
            : deck
            ? `No flashcards in ${deck.name} yet. Choose this deck when you write or edit a card.`
            : subjects?.length
            ? "No flashcards yet. Ask Owl about a topic and choose Make flashcard, or write one yourself."
            : "Flashcards belong to a subject. Create a subject in your library first."}
        </p>
      )}
      {!!shown?.length && (
        <>
          <p className="mb-2 flex flex-wrap items-center gap-x-3 text-sm text-muted">
            {plural(shown.length, "flashcard")}
            {deck && ` in ${deck.name}`}
            {deck && (
              <Link href={hrefFor("")} className="inline-flex min-h-11 items-center text-primary underline underline-offset-4">
                Show all
              </Link>
            )}
          </p>
          <ul className="divide-y divide-border border-y border-border">
            {shown.slice(0, limit).map((c) => (
              <li key={c.id} className="flex items-start gap-2 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium break-words">{plainFront(c)}</p>
                  <p className="line-clamp-2 text-sm break-words text-muted">{c.back || (c.picture && `Hidden part ${c.picture.box + 1} of ${c.picture.boxes.length}`)}</p>
                  <p className="mt-1 text-sm text-muted">
                    {name(c.subject_id)}
                    {c.kind !== "basic" && ` · ${KINDS[c.kind].label}`}
                    {c.source_url && (
                      <>
                        {" · "}
                        <WebSource url={c.source_url} title={c.source_title} />
                      </>
                    )}
                    {c.source_page && c.source_resource_id && (
                      <>
                        {" · "}
                        <Link
                          href={`/read/${c.source_resource_id}?page=${c.source_page}&card=${c.id}`}
                          className="text-accent underline underline-offset-4"
                        >
                          {c.source_title}, page {c.source_page}
                        </Link>
                      </>
                    )}
                  </p>
                </div>
                <IconButton label={`Review history: ${plainFront(c)}`} onClick={() => setHistory(c)}>
                  <History aria-hidden className="size-4" />
                </IconButton>
                <IconButton label={`Edit: ${plainFront(c)}`} onClick={() => setEditing(c)}>
                  <Pencil aria-hidden className="size-4" />
                </IconButton>
                <IconButton label={`Delete: ${plainFront(c)}`} onClick={() => setDeleting(c)}>
                  <Trash2 aria-hidden className="size-4" />
                </IconButton>
              </li>
            ))}
          </ul>
          {shown.length > limit && (
            <Button className="mt-4" onClick={() => setLimit(limit + STEP)}>
              Show {Math.min(STEP, shown.length - limit)} more of {shown.length}
            </Button>
          )}
        </>
      )}
      <CardDialog draft={draft} onClose={() => setDraft(null)} />
      <PictureDialog draft={picture} onClose={() => setPicture(null)} />
      {history && <CardHistory card={history} onClose={() => setHistory(null)} />}
      {importing && <ImportDialog subjects={subjects!} subjectId={deck?.subject_id ?? (subjectId || undefined)} onClose={() => setImporting(false)} />}
      <CardDialog card={editing} onClose={() => setEditing(null)} />
      <ConfirmDelete
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title="Delete this flashcard?"
        description="Its review history is deleted with it. This cannot be undone."
        action="Delete flashcard"
        mutation={remove}
      />
    </>
  );
}

export default function CardsPage() {
  return (
    <Suspense fallback={<Skeleton label="Loading flashcards" />}>
      <Cards />
    </Suspense>
  );
}
