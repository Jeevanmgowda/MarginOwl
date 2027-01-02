"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap, type Card } from "@/lib/api";
import { KINDS } from "@/lib/cards";
import { decksQuery, subjectsQuery } from "@/lib/queries";
import { Button, Dialog, ErrorNotice, Field } from "./ui";

export type CardDraft = {
  subject_id?: string;
  deck_id?: string | null;
  kind?: Card["kind"];
  front: string;
  back: string;
  hint?: string;
  choices?: string[];
  source?: { resource_id: string; title: string; page: number; quote: string };
  web?: { url: string; title: string; quote: string };
  /** Saving approves this suggestion. The server keeps its source. */
  suggestion_id?: string;
};

type Props = { draft?: CardDraft | null; card?: Card | null; onClose: () => void; onSaved?: () => void };

/** Create or edit a card. Drafts made from an answer or a highlight are only saved after the student approves them. */
export function CardDialog(props: Props) {
  const { draft, card, onClose } = props;
  return (
    <Dialog open={!!(card ?? draft)} onClose={onClose} title={card ? "Edit flashcard" : "New flashcard"}>
      <CardForm {...props} />
    </Dialog>
  );
}

function CardForm({ draft, card, onClose, onSaved }: Props) {
  const initial = card ?? draft;
  const { data: subjects } = useQuery(subjectsQuery);
  const { data: decks } = useQuery(decksQuery);
  const [kind, setKind] = useState(initial?.kind ?? "basic");
  const [chosenSubject, setSubject] = useState(initial?.subject_id);
  const subjectId = chosenSubject ?? subjects?.[0]?.id ?? "";
  const choices = decks?.filter((d) => d.subject_id === subjectId) ?? [];
  const save = useMutation({
    mutationFn: (body: { kind: Card["kind"]; front: string; back: string; hint: string; choices: string[]; deck_id: string | null }) =>
      card
        ? unwrap(api.PUT("/api/v1/cards/{card_id}", { params: { path: { card_id: card.id } }, body }))
        : unwrap(
            api.POST("/api/v1/cards", {
              body: {
                ...body,
                kind: body.kind === "image" ? "basic" : body.kind, // never an image here
                subject_id: subjectId,
                suggestion_id: draft?.suggestion_id ?? null,
                source_resource_id: draft?.source?.resource_id ?? null,
                source_page: draft?.source?.page ?? null,
                source_quote: Array.from((draft?.source ?? draft?.web)?.quote ?? "").slice(0, 1000).join(""),
                source_url: draft?.web?.url ?? null,
                source_title: draft?.web?.title ?? null,
              },
            }),
          ),
    onSuccess: () => {
      onClose();
      onSaved?.();
    },
  });
  const cloze = kind === "cloze";
  const image = kind === "image"; // made in the picture dialog, and only edited here
  const multiple = kind === "multiple_choice";
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const wrong = String(form.get("choices") ?? "").split("\n");
        save.mutate({
          kind,
          front: String(form.get("front")),
          back: String(form.get("back")),
          hint: String(form.get("hint")),
          choices: multiple ? wrong.map((c) => c.trim()).filter(Boolean) : [],
          deck_id: String(form.get("deck_id") ?? "") || null,
        });
      }}
    >
      {!initial?.subject_id && (
        <Field label="Subject">
          <select value={subjectId} onChange={(e) => setSubject(e.target.value)} required className="control">
            {subjects?.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {!!choices.length && (
        <Field label="Deck">
          <select key={subjectId} name="deck_id" defaultValue={initial?.deck_id ?? ""} className="control">
            <option value="">No deck</option>
            {choices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {!image && <Field label="Type" hint={KINDS[kind].hint}>
        <select value={kind} onChange={(e) => setKind(e.target.value as Card["kind"])} className="control">
          {Object.entries(KINDS).filter(([value]) => value !== "image").map(([value, { label }]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </Field>}
      <Field label={cloze ? "Sentence" : "Question"}>
        <textarea name="front" required rows={2} maxLength={2000} defaultValue={initial?.front} className="control" />
      </Field>
      <Field
        label={cloze ? "Extra explanation (optional)" : image ? "Answer (optional)" : multiple ? "Correct answer" : "Answer"}
        hint="Markdown and $maths$ both work."
      >
        <textarea
          name="back"
          required={!cloze && !image}
          rows={multiple ? 2 : cloze ? 3 : 7}
          maxLength={8000}
          defaultValue={initial?.back}
          className="control"
        />
      </Field>
      {multiple && (
        <Field label="Wrong choices" hint="One on each line, up to five.">
          <textarea name="choices" required rows={3} defaultValue={initial?.choices?.join("\n")} className="control" />
        </Field>
      )}
      <Field label="Hint (optional)" hint="You can show it during a review. Those reviews are not counted as remembered.">
        <input name="hint" maxLength={500} defaultValue={initial?.hint} className="control" />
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
  );
}
