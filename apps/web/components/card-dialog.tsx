"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { api, unwrap, type Card } from "@/lib/api";
import { subjectsQuery } from "@/lib/queries";
import { Button, Dialog, ErrorNotice, Field } from "./ui";

export type CardDraft = {
  subject_id?: string;
  front: string;
  back: string;
  source?: { resource_id: string; title: string; page: number; quote: string };
};

/** Create or edit a card. Drafts made from an answer or a highlight are only saved after the student approves them. */
export function CardDialog({
  draft,
  card,
  onClose,
  onSaved,
}: {
  draft?: CardDraft | null;
  card?: Card | null;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const { data: subjects } = useQuery(subjectsQuery);
  const save = useMutation({
    mutationFn: ({ subject_id, ...text }: { front: string; back: string; subject_id: string }) =>
      card
        ? unwrap(api.PUT("/api/v1/cards/{card_id}", { params: { path: { card_id: card.id } }, body: text }))
        : unwrap(
            api.POST("/api/v1/cards", {
              body: {
                ...text,
                subject_id,
                source_resource_id: draft?.source?.resource_id ?? null,
                source_page: draft?.source?.page ?? null,
                source_quote: draft?.source?.quote.slice(0, 1000) ?? "",
              },
            }),
          ),
    onSuccess: () => {
      onClose();
      onSaved?.();
    },
  });
  const close = () => {
    save.reset();
    onClose();
  };
  const initial = card ?? draft;
  return (
    <Dialog open={!!initial} onClose={close} title={card ? "Edit flashcard" : "New flashcard"}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          save.mutate({
            front: String(form.get("front")),
            back: String(form.get("back")),
            subject_id: draft?.subject_id ?? String(form.get("subject_id")),
          });
        }}
      >
        {!card && !draft?.subject_id && (
          <Field label="Subject">
            <select name="subject_id" required className="control">
              {subjects?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Question">
          <textarea name="front" required rows={2} maxLength={2000} defaultValue={initial?.front} className="control" />
        </Field>
        <Field label="Answer" hint="Markdown and $maths$ both work.">
          <textarea name="back" required rows={7} maxLength={8000} defaultValue={initial?.back} className="control" />
        </Field>
        {draft?.source && (
          <p className="border-l-2 border-rule pl-3 text-sm text-muted">
            Source: {draft.source.title}, page {draft.source.page}
          </p>
        )}
        {save.error && <ErrorNotice>{save.error.message}</ErrorNotice>}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" busy={save.isPending}>
            {card ? "Save changes" : "Save flashcard"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
