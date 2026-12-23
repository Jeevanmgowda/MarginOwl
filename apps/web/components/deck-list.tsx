"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api, unwrap, type Deck, type Subject } from "@/lib/api";
import { plural } from "@/lib/format";
import { decksQuery } from "@/lib/queries";
import { Button, ConfirmDelete, Dialog, ErrorNotice, Field, IconButton, LinkButton } from "./ui";

export function DeckList({
  subjects,
  subjectId,
  selected,
  hrefFor,
  onDeleted,
}: {
  subjects: Subject[];
  subjectId: string;
  selected: string;
  hrefFor: (deck: string) => string;
  onDeleted: (deck: string) => void;
}) {
  const decks = useQuery(decksQuery);
  const [editing, setEditing] = useState<Deck | "new" | null>(null);
  const [deleting, setDeleting] = useState<Deck | null>(null);
  const existing = editing === "new" ? null : editing;
  const save = useMutation({
    mutationFn: (body: { name: string; subject_id: string }) =>
      existing
        ? unwrap(api.PUT("/api/v1/decks/{deck_id}", { params: { path: { deck_id: existing.id } }, body: { name: body.name } }))
        : unwrap(api.POST("/api/v1/decks", { body })),
    onSuccess: () => setEditing(null),
  });
  const remove = useMutation({
    mutationFn: () => unwrap(api.DELETE("/api/v1/decks/{deck_id}", { params: { path: { deck_id: deleting!.id } } })),
    onSuccess: () => {
      onDeleted(deleting!.id);
      setDeleting(null);
    },
  });
  const close = () => {
    save.reset();
    setEditing(null);
  };
  const shown = decks.data?.filter((d) => !subjectId || d.subject_id === subjectId) ?? [];

  return (
    <section aria-labelledby="decks" className="mb-8">
      <div className="mb-1 flex items-center justify-between gap-3">
        <h2 id="decks" className="text-lg font-semibold">
          Decks
        </h2>
        <Button variant="ghost" onClick={() => setEditing("new")}>
          <Plus aria-hidden className="size-4" /> New deck
        </Button>
      </div>
      {decks.error && <ErrorNotice onRetry={() => void decks.refetch()}>{decks.error.message}</ErrorNotice>}
      {decks.data && !shown.length && (
        <p className="text-sm text-muted">A deck groups cards inside a subject, for example one for each unit or exam.</p>
      )}
      {!!shown.length && (
        <ul className="divide-y divide-border border-y border-border">
          {shown.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-x-1">
              <Link
                href={hrefFor(d.id === selected ? "" : d.id)}
                aria-current={d.id === selected || undefined}
                className="min-w-40 flex-1 py-2.5 aria-[current]:border-l-2 aria-[current]:border-primary aria-[current]:pl-3"
              >
                <span className="block font-medium break-words">{d.name}</span>
                <span className="block text-sm text-muted tabular-nums">
                  {!subjectId && subjects.length > 1 && `${subjects.find((s) => s.id === d.subject_id)?.name} · `}
                  {plural(d.card_count, "card")}
                </span>
              </Link>
              <div className="ml-auto flex items-center gap-x-1">
                {!!d.due_count && (
                  <LinkButton href={`/review?deck=${d.id}`} aria-label={`Review ${d.due_count} from ${d.name}`}>
                    Review {d.due_count}
                  </LinkButton>
                )}
                <IconButton label={`Rename deck: ${d.name}`} onClick={() => setEditing(d)}>
                  <Pencil aria-hidden className="size-4" />
                </IconButton>
                <IconButton label={`Delete deck: ${d.name}`} onClick={() => setDeleting(d)}>
                  <Trash2 aria-hidden className="size-4" />
                </IconButton>
              </div>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={!!editing} onClose={close} title={existing ? "Rename deck" : "New deck"}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            save.mutate({ name: String(form.get("name")), subject_id: String(form.get("subject_id")) });
          }}
        >
          {!existing && (
            <Field label="Subject">
              <select name="subject_id" defaultValue={subjectId || undefined} className="control">
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="Name">
            <input name="name" required maxLength={120} pattern=".*\S.*" defaultValue={existing?.name} className="control" />
          </Field>
          {save.error && <ErrorNotice>{save.error.message}</ErrorNotice>}
          <div className="flex justify-end">
            <Button type="submit" variant="primary" busy={save.isPending}>
              {existing ? "Save changes" : "Create deck"}
            </Button>
          </div>
        </form>
      </Dialog>
      <ConfirmDelete
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title="Delete this deck?"
        description="Its flashcards and their review history stay. They will no longer be in a deck."
        action="Delete deck"
        mutation={remove}
      />
    </section>
  );
}
