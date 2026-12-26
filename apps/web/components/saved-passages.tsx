"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { api, unwrap, type SavedPassage } from "@/lib/api";
import { passagesQuery } from "@/lib/queries";
import { CardDialog, type CardDraft } from "./card-dialog";
import { Button, ConfirmDelete, ErrorNotice, IconButton } from "./ui";
import { WebSource } from "./web-source";

function Passage({ passage: p, onMakeCard }: { passage: SavedPassage; onMakeCard: (draft: CardDraft) => void }) {
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: () => unwrap(api.DELETE("/api/v1/passages/{passage_id}", { params: { path: { passage_id: p.id } } })),
    onSuccess: () => setConfirming(false),
  });
  const web = p.source_url ? { url: p.source_url, title: p.source_title, quote: p.text } : undefined;
  return (
    <li className="py-4">
      <blockquote className="max-w-prose border-l-2 border-rule pl-3 font-serif break-words whitespace-pre-line">{p.text}</blockquote>
      <div className="mt-2 flex items-center justify-between gap-3">
        <p className="min-w-0 text-sm text-muted">
          {p.source_url ? <WebSource url={p.source_url} title={p.source_title} /> : p.source_title}
        </p>
        <div className="flex shrink-0 items-center gap-1">
          <Button onClick={() => onMakeCard({ subject_id: p.subject_id, front: "", back: p.text, web })}>Make a flashcard</Button>
          <IconButton label={`Delete passage: ${p.text.slice(0, 60)}`} onClick={() => setConfirming(true)}>
            <Trash2 aria-hidden className="size-4" />
          </IconButton>
        </div>
      </div>
      <ConfirmDelete
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Delete this passage?"
        description="Flashcards made from it are kept."
        action="Delete passage"
        mutation={remove}
      />
    </li>
  );
}

/** Text saved with the browser extension. Nothing is shown before there is some, because it cannot be added here. */
export function SavedPassages({ subjectId }: { subjectId: string }) {
  const { data, error, refetch } = useQuery(passagesQuery(subjectId));
  const [draft, setDraft] = useState<CardDraft | null>(null);
  const [notice, setNotice] = useState("");
  if (!data && error) return <ErrorNotice onRetry={() => void refetch()}>{error.message}</ErrorNotice>;
  if (!data?.length) return null;
  return (
    <section aria-labelledby="passages" className="mt-8">
      <h2 id="passages" className="font-semibold">
        Saved passages
      </h2>
      <p role="status" className="text-sm font-medium">
        {notice}
      </p>
      <ul className="mt-2 divide-y divide-border border-y border-border">
        {data.map((p) => (
          <Passage key={p.id} passage={p} onMakeCard={setDraft} />
        ))}
      </ul>
      <CardDialog draft={draft} onClose={() => setDraft(null)} onSaved={() => setNotice("Flashcard saved. It is due for review now.")} />
    </section>
  );
}
