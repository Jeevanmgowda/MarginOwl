"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, errorMessage, sessionFetch, type Import, type Subject } from "@/lib/api";
import { plural } from "@/lib/format";
import { decksQuery } from "@/lib/queries";
import { Button, Dialog, ErrorNotice, Field } from "./ui";

async function send(form: FormData, save: boolean): Promise<Import> {
  form.set("save", String(save));
  if (!form.get("deck_id")) form.delete("deck_id");
  const request = new Request(new URL("/api/v1/cards/import", window.location.origin), { method: "POST", body: form });
  const response = await sessionFetch(request).catch(() => {
    throw new ApiError("You appear to be offline. Check your connection and try again.", 0);
  });
  const reply = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(errorMessage(reply, response.status), response.status);
  return reply;
}

/** Shows what a file would add before anything is saved. */
export function ImportDialog({ subjects, subjectId, onClose }: { subjects: Subject[]; subjectId?: string; onClose: () => void }) {
  const [subject, setSubject] = useState(subjectId ?? subjects[0]!.id);
  const [form, setForm] = useState<FormData | null>(null);
  const { data: decks } = useQuery(decksQuery);
  const ofSubject = decks?.filter((d) => d.subject_id === subject) ?? [];
  const check = useMutation({
    meta: { quiet: true },
    mutationFn: (data: FormData) => send(data, false),
    onSuccess: (_, data) => {
      save.reset();
      setForm(data);
    },
  });
  const save = useMutation({ mutationFn: () => send(form!, true) });
  const result = save.data ?? check.data;

  return (
    <Dialog open onClose={onClose} title="Import flashcards">
      {!form ? (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            check.mutate(new FormData(e.currentTarget));
          }}
        >
          <div className="space-y-2 rounded-md bg-sunken p-3 text-sm text-muted">
            <p><strong className="text-text">CSV</strong> &mdash; One question and answer per row, with an optional hint.</p>
            <p><strong className="text-text">Anki (.apkg)</strong> &mdash; Export the package without media.</p>
          </div>
          <Field label="File">
            <input name="file" type="file" required accept=".csv,.tsv,.txt,.apkg,text/csv" className="control" />
          </Field>
          <Field label="Subject">
            <select name="subject_id" value={subject} onChange={(e) => setSubject(e.target.value)} className="control">
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          {!!ofSubject.length && (
            <Field label="Deck">
              <select name="deck_id" className="control">
                <option value="">No deck</option>
                {ofSubject.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {check.error && <ErrorNotice>{check.error.message}</ErrorNotice>}
          <div className="flex justify-end">
            <Button type="submit" variant="primary" busy={check.isPending}>
              Check file
            </Button>
          </div>
        </form>
      ) : (
        <div className="space-y-4">
          <p role="status" className="font-medium">
            {save.data ? `${plural(save.data.count, "flashcard")} added.` : `${plural(result!.count, "flashcard")} can be added.`}
          </p>
          {result!.note && <p className="text-sm text-muted">{result!.note}</p>}
          {!save.data && !!result!.first.length && (
            <ul className="divide-y divide-border border-y border-border">
              {result!.first.map((c) => (
                <li key={c.front} className="py-2">
                  <p className="font-medium break-words">{c.front}</p>
                  <p className="line-clamp-2 text-sm break-words text-muted">{c.back}</p>
                </li>
              ))}
            </ul>
          )}
          {!!result!.skipped.length && (
            <details>
              <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">{plural(result!.skipped.length, "row")} left out</summary>
              <ul className="max-h-48 space-y-1 overflow-y-auto text-sm" tabIndex={0} aria-label="Rows left out">
                {result!.skipped.map((r) => (
                  <li key={r.row}>
                    Row {r.row}: {r.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {save.error && <ErrorNotice>{save.error.message}</ErrorNotice>}
          <div className="flex flex-wrap justify-end gap-2">
            {save.data ? (
              <Button variant="primary" onClick={onClose}>
                Done
              </Button>
            ) : (
              <>
                <Button
                  disabled={save.isPending}
                  onClick={() => {
                    if (save.isPending) return;
                    save.reset();
                    setForm(null);
                  }}
                >
                  Choose another file
                </Button>
                <Button variant="primary" disabled={!result!.count} busy={save.isPending} onClick={() => save.mutate()}>
                  Add {plural(result!.count, "flashcard")}
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
