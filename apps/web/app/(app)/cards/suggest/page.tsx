"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useRef, useState } from "react";
import { CardDialog, type CardDraft } from "@/components/card-dialog";
import { Markdown } from "@/components/markdown";
import { Button, ErrorNotice, Field, LinkButton, Skeleton } from "@/components/ui";
import { api, unwrap, type Suggestion } from "@/lib/api";
import { fillBlanks, KINDS, plainFront } from "@/lib/cards";
import { plural } from "@/lib/format";
import { configQuery, decksQuery, resourcesQuery, suggestionsQuery, usageQuery } from "@/lib/queries";

const SCOPES = {
  resource: "The whole document",
  chapter: "One chapter",
  page: "One page",
  topic: "One topic",
} as const;
type Scope = keyof typeof SCOPES;

function Suggest() {
  const queryClient = useQueryClient();
  const params = useSearchParams();
  const linkedPage = params.get("page");
  const { data: config } = useQuery(configQuery);
  const { data: usage } = useQuery(usageQuery);
  const { data: decks } = useQuery(decksQuery);
  const resources = useQuery(resourcesQuery);
  const suggestions = useQuery(suggestionsQuery);
  const ready = resources.data?.filter((r) => r.status === "ready" || r.status === "partial");
  const [chosen, setChosen] = useState(params.get("resource") ?? "");
  const resource = ready?.find((r) => r.id === chosen) ?? ready?.[0];
  const [scope, setScope] = useState<Scope>(linkedPage ? "chapter" : "resource");
  const [notice, setNotice] = useState("");
  const [draft, setDraft] = useState<CardDraft | null>(null);
  const list = useRef<HTMLHeadingElement>(null);
  const subjectDecks = decks?.filter((d) => d.subject_id === resource?.subject_id) ?? [];

  // The buttons of a finished suggestion disappear, so focus moves to the heading instead of being lost.
  const refresh = () => queryClient.invalidateQueries({ queryKey: suggestionsQuery.queryKey });
  const finish = async (text: string) => {
    await refresh(); // stay busy until the list matches the message
    setNotice(text);
    list.current?.focus();
  };

  const write = useMutation({
    mutationFn: (form: FormData) =>
      unwrap(
        api.POST("/api/v1/cards/suggestions", {
          body: {
            resource_id: resource!.id,
            deck_id: String(form.get("deck_id") ?? "") || null,
            scope,
            page_number: form.has("page_number") ? Number(form.get("page_number")) : null,
            topic: String(form.get("topic") ?? ""),
            count: Number(form.get("count")),
          },
        }),
      ),
    onMutate: () => setNotice(""),
    onSuccess: async ({ covered, suggestions }) => {
      await refresh();
      setNotice(
        !covered
          ? "This document has no text about that. Try another topic or page."
          : suggestions.length
            ? `${plural(suggestions.length, "new suggestion")} to check.`
            : "No new flashcards came out of this. Try another part of the document.",
      );
    },
  });
  const add = useMutation({
    mutationFn: (s: Suggestion) =>
      unwrap(
        api.POST("/api/v1/cards", {
          body: {
            suggestion_id: s.id,
            subject_id: s.subject_id,
            deck_id: s.deck_id,
            kind: s.kind,
            front: s.front,
            back: s.back,
            choices: s.choices,
            source_quote: "",
          },
        }),
      ),
    onSuccess: () => finish("Flashcard added. It is due for review now."),
  });
  const discard = useMutation({
    mutationFn: (s: Suggestion) =>
      unwrap(api.DELETE("/api/v1/cards/suggestions/{suggestion_id}", { params: { path: { suggestion_id: s.id } } })),
    onSuccess: () => finish("Suggestion discarded."),
  });
  const busy = add.isPending || discard.isPending;
  const failed = add.error ?? discard.error;
  const loadError = resources.error ?? suggestions.error;

  if (loadError) {
    const retry = () => void Promise.all([resources.refetch(), suggestions.refetch()]);
    return <ErrorNotice onRetry={retry}>{loadError.message}</ErrorNotice>;
  }
  if (!ready || !suggestions.data) return <Skeleton label="Loading suggestions" />;

  return (
    <>
      <h1 className="font-serif text-3xl font-semibold">Suggest flashcards</h1>
      <p className="mt-2 mb-6 max-w-prose text-muted">
        Owl writes cards from your document. AI can get things wrong, so check each one against its source. A card is only
        added when you say so.
      </p>

      {config?.ai === "none" && (
        <p className="rounded-md bg-sunken p-3 text-sm">
          AI is not set up on this server, so Owl cannot suggest cards. You can still write your own.
        </p>
      )}
      {config?.ai === "demo" && (
        <p className="mb-4 rounded-md bg-sunken p-3 text-sm">
          Demo mode: these cards only rearrange sentences from your document. No AI model is used.
        </p>
      )}
      {config && config.ai !== "none" && !resource && (
        <div>
          <p className="mb-4 text-muted">Cards are written from a document. Upload one first.</p>
          <LinkButton href="/library">Go to library</LinkButton>
        </div>
      )}
      {config && config.ai !== "none" && resource && (
        <form
          className="grid max-w-2xl gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            write.mutate(new FormData(e.currentTarget));
          }}
        >
          <Field label="Document">
            <select value={resource.id} onChange={(e) => setChosen(e.target.value)} className="control">
              {ready.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Part to cover">
            <select value={scope} onChange={(e) => setScope(e.target.value as Scope)} className="control">
              {Object.entries(SCOPES).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          {(scope === "chapter" || scope === "page") && (
            <Field label={scope === "page" ? "Page" : "A page in that chapter"}>
              <input
                key={resource.id}
                name="page_number"
                type="number"
                required
                min={1}
                max={resource.page_count ?? undefined}
                defaultValue={linkedPage ?? resource.last_page}
                className="control"
              />
            </Field>
          )}
          {scope === "topic" && (
            <Field label="Topic">
              <input name="topic" required maxLength={300} pattern=".*\S.*" className="control" />
            </Field>
          )}
          <Field label="How many at most">
            <select name="count" defaultValue="10" className="control">
              {[5, 10, 20].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </Field>
          {!!subjectDecks.length && (
            <Field label="Deck">
              <select key={resource.subject_id} name="deck_id" className="control">
                <option value="">No deck</option>
                {subjectDecks.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
            <Button type="submit" variant="primary" busy={write.isPending}>
              {write.isPending ? "Writing cards" : "Suggest flashcards"}
            </Button>
            {usage && (
              <span className="text-sm text-muted tabular-nums">
                {write.isPending
                  ? "This can take a minute or two."
                  : `${Math.max(0, usage.ai_cards_limit - usage.ai_cards_today)} of ${usage.ai_cards_limit} left today`}
              </span>
            )}
          </div>
          {write.error && (
            <div className="sm:col-span-2">
              <ErrorNotice>{write.error.message}</ErrorNotice>
            </div>
          )}
        </form>
      )}
      <p role="status" className="mt-4 min-h-6 text-sm font-medium">
        {notice}
      </p>

      <h2 ref={list} tabIndex={-1} className="mt-4 mb-1 text-lg font-semibold outline-none">
        To check
      </h2>
      {failed && <ErrorNotice>{failed.message}</ErrorNotice>}
      {!suggestions.data.length && <p className="text-muted">Nothing to check.</p>}
      <ul className="divide-y divide-border">
        {suggestions.data.map((s) => (
          <li key={s.id} className="py-5">
            <article aria-label={plainFront(s)} className="border-l-2 border-rule pl-4">
              <p className="mb-2 text-sm text-muted">
                {KINDS[s.kind].label}
                {s.deck_id && ` · ${decks?.find((d) => d.id === s.deck_id)?.name ?? ""}`}
              </p>
              <Markdown>{s.kind === "cloze" ? fillBlanks(s.front) : s.front}</Markdown>
              {s.back && (
                <div className="mt-3">
                  <p className="text-sm text-muted">{s.kind === "cloze" ? "Extra explanation" : "Answer"}</p>
                  <Markdown>{s.back}</Markdown>
                </div>
              )}
              {!!s.choices.length && (
                <div className="mt-3">
                  <p className="text-sm text-muted">Wrong choices</p>
                  {s.choices.map((c) => (
                    <Markdown key={c}>{c}</Markdown>
                  ))}
                </div>
              )}
              {s.source_page && (
                <p className="mt-3 text-sm text-muted">
                  Source:{" "}
                  {s.source_resource_id ? (
                    <Link
                      href={`/read/${s.source_resource_id}?page=${s.source_page}`}
                      // Handed over in memory, because text from a document does not belong in a URL.
                      onClick={() =>
                        queryClient.setQueryData(["cited", s.source_resource_id, s.source_page], s.source_quote)
                      }
                      className="text-accent underline underline-offset-4"
                    >
                      {s.source_title}, page {s.source_page}
                    </Link>
                  ) : (
                    `${s.source_title}, page ${s.source_page} (document deleted)`
                  )}
                </p>
              )}
              <div className="mt-4 flex flex-wrap gap-2">
                <Button disabled={busy} busy={add.isPending && add.variables.id === s.id} onClick={() => add.mutate(s)}>
                  Add
                </Button>
                <Button
                  disabled={busy}
                  onClick={() =>
                    setDraft({
                      ...s,
                      suggestion_id: s.id,
                      source:
                        s.source_resource_id && s.source_page
                          ? { resource_id: s.source_resource_id, title: s.source_title, page: s.source_page, quote: s.source_quote }
                          : undefined,
                    })
                  }
                >
                  Edit
                </Button>
                <Button variant="ghost" disabled={busy} onClick={() => discard.mutate(s)}>
                  Discard
                </Button>
              </div>
            </article>
          </li>
        ))}
      </ul>
      <CardDialog draft={draft} onClose={() => setDraft(null)} onSaved={() => void finish("Flashcard added. It is due for review now.")} />
    </>
  );
}

export default function SuggestPage() {
  return (
    <Suspense fallback={<Skeleton label="Loading suggestions" />}>
      <Suggest />
    </Suspense>
  );
}
