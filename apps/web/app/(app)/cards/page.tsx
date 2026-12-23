"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { CardDialog, type CardDraft } from "@/components/card-dialog";
import { Button, ConfirmDelete, ErrorNotice, IconButton, LinkButton, Skeleton } from "@/components/ui";
import { api, unwrap, type Card } from "@/lib/api";
import { plural } from "@/lib/format";
import { cardsQuery, dueQuery, subjectsQuery } from "@/lib/queries";

function Cards() {
  const router = useRouter();
  const subjectId = useSearchParams().get("subject") ?? "";
  const cards = useQuery(cardsQuery);
  const { data: subjects } = useQuery(subjectsQuery);
  const { data: due } = useQuery(dueQuery);
  const [draft, setDraft] = useState<CardDraft | null>(null);
  const [editing, setEditing] = useState<Card | null>(null);
  const [deleting, setDeleting] = useState<Card | null>(null);
  const remove = useMutation({
    mutationFn: () => unwrap(api.DELETE("/api/v1/cards/{card_id}", { params: { path: { card_id: deleting!.id } } })),
    onSuccess: () => setDeleting(null),
  });

  if (cards.error) return <ErrorNotice onRetry={() => void cards.refetch()}>{cards.error.message}</ErrorNotice>;
  const shown = cards.data?.filter((c) => !subjectId || c.subject_id === subjectId);
  const name = (id: string) => subjects?.find((s) => s.id === id)?.name;

  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-serif text-3xl font-semibold">Flashcards</h1>
        <div className="flex gap-2">
          <Button disabled={!subjects?.length} onClick={() => setDraft({ subject_id: subjectId || undefined, front: "", back: "" })}>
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
      {!shown && <Skeleton label="Loading flashcards" />}
      {shown?.length === 0 && (
        <p className="text-muted">
          {subjects?.length
            ? "No flashcards yet. Ask Owl about a topic and choose Make flashcard, or write one yourself."
            : "Flashcards belong to a subject. Create a subject in your library first."}
        </p>
      )}
      {!!shown?.length && (
        <>
          <p className="mb-2 text-sm text-muted">{plural(shown.length, "flashcard")}</p>
          <ul className="divide-y divide-border border-y border-border">
            {shown.map((c) => (
              <li key={c.id} className="flex items-start gap-2 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium break-words">{c.front}</p>
                  <p className="line-clamp-2 text-sm break-words text-muted">{c.back}</p>
                  <p className="mt-1 text-sm text-muted">
                    {name(c.subject_id)}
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
                <IconButton label={`Edit: ${c.front}`} onClick={() => setEditing(c)}>
                  <Pencil aria-hidden className="size-4" />
                </IconButton>
                <IconButton label={`Delete: ${c.front}`} onClick={() => setDeleting(c)}>
                  <Trash2 aria-hidden className="size-4" />
                </IconButton>
              </li>
            ))}
          </ul>
        </>
      )}
      <CardDialog draft={draft} onClose={() => setDraft(null)} />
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
