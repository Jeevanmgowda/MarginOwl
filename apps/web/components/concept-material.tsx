"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Schemas } from "@marginowl/api-client";
import { useState } from "react";
import { api, unwrap } from "@/lib/api";
import { plainFront } from "@/lib/cards";
import { cardsQuery, conceptQuery } from "@/lib/queries";
import { CardDialog, type CardDraft } from "./card-dialog";
import { SuggestLink } from "./guide";
import { Markdown } from "./markdown";
import { SourceLink } from "./source-link";
import { Button, ErrorNotice, Field, Margin, Skeleton } from "./ui";

export function ConceptMaterial({ data }: { data: Schemas["ConceptDetailOut"] }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<CardDraft | null>(null);
  const cards = useQuery(cardsQuery);
  const client = useQueryClient();
  const { concept, definition, sources } = data;
  const save = useMutation({
    mutationFn: (text: string) => unwrap(api.PUT("/api/v1/learning/concepts/{concept_id}/definition", {
      params: { path: { concept_id: concept.id } }, body: { definition: text },
    })),
    onSuccess: (detail) => {
      client.setQueryData(conceptQuery(concept.id).queryKey, detail);
      setEditing(false);
    },
  });
  const pages = new Set(sources.map(s => `${s.resource_id}:${s.page}`));
  const related = cards.data?.filter(c => pages.has(`${c.source_resource_id}:${c.source_page}`));
  return (
    <>
      <Margin note="Definition">
        {editing ? (
          <form className="space-y-3" onSubmit={e => {
            e.preventDefault();
            save.mutate(String(new FormData(e.currentTarget).get("definition")));
          }}>
            <Field label="In your own words" hint="Leave blank to remove your definition.">
              <textarea className="control" rows={4} name="definition" maxLength={4000} defaultValue={definition} disabled={save.isPending} />
            </Field>
            {save.error && <ErrorNotice>{save.error.message}</ErrorNotice>}
            <Button variant="primary" type="submit" busy={save.isPending}>Save definition</Button>{" "}
            <Button type="button" disabled={save.isPending} onClick={() => setEditing(false)}>Cancel</Button>
          </form>
        ) : (
          <>
            {definition && <p className="mb-2 break-words whitespace-pre-wrap">{definition}</p>}
            <Button onClick={() => { save.reset(); setEditing(true); }}>{definition ? "Edit definition" : "Write a definition"}</Button>
          </>
        )}
        <SuggestLink data={data} />
      </Margin>
      <Margin note="Study material">
        <h2 className="font-semibold">Passages from your quizzes</h2>
        {!sources.length && <p className="text-muted">No linked documents remain in your library.</p>}
        {sources.map((s, i) => (
          <article key={i} className="mt-3 space-y-2 border-b border-border pb-4">
            {s.chapter && <h3 className="break-words font-medium">{s.chapter}</h3>}
            <blockquote className="font-serif break-words">{s.quote}</blockquote>
            <SourceLink resourceId={s.resource_id} title={s.title} page={s.page} quote={s.quote} />
            <Button onClick={() => setDraft({ subject_id: concept.subject_id, front: concept.name, back: definition || s.quote, source: s })}>
              Create card from page {s.page}
            </Button>
          </article>
        ))}
        {!!sources.length && <>
          <h2 className="mt-5 font-semibold">Flashcards from these pages</h2>
          {cards.error ? <ErrorNotice onRetry={() => void cards.refetch()}>{cards.error.message}</ErrorNotice>
            : !related ? <Skeleton label="Loading cards" /> : !related.length ? <p className="text-muted">No cards from these pages yet.</p>
            : related.map(c => (
              <details key={c.id} className="border-b border-border pb-2">
                <summary className="min-h-11 cursor-pointer py-3 break-words">{plainFront(c)}</summary>
                <Markdown>{c.back}</Markdown>
              </details>
            ))}
        </>}
        <CardDialog draft={draft} onClose={() => setDraft(null)} />
      </Margin>
    </>
  );
}
