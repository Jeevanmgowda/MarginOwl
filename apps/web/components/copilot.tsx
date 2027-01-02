"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowUp, Layers, Plus, Square } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Citation, ExplainRequest, Message, Resource } from "@/lib/api";
import { LANGUAGES, MODES } from "@/lib/choices";
import { configQuery, meQuery } from "@/lib/queries";
import type { Tutor } from "@/lib/use-tutor";
import type { CardDraft } from "./card-dialog";
import { Markdown } from "./markdown";
import { Dictate, ReadAloud } from "./voice";
import { Button, ErrorNotice, IconButton, Skeleton } from "./ui";

const SCOPES = { resource: "Whole document", chapter: "This chapter", page: "This page", subject: "Whole subject" } as const;

const LABELS: Record<Message["evidence"], string> = {
  "": "",
  supported: "From your material",
  weak: "Partial match in your material",
  insufficient: "Not covered in your material",
  general: "General knowledge, not from your material",
  passages: "Matching passages",
};

function Choice<K extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: K;
  options: Record<K, string>;
  onChange: (value: K) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value as K)}
      className="min-h-11 min-w-0 flex-1 rounded-md border border-strong bg-surface px-2 text-base lg:text-sm"
    >
      {(Object.entries(options) as [K, string][]).map(([key, text]) => (
        <option key={key} value={key}>
          {text}
        </option>
      ))}
    </select>
  );
}

function Sources({ citations, onCite }: { citations: Citation[]; onCite: (c: Citation) => void }) {
  return (
    <ul className="mt-3 space-y-1">
      {citations.map((c) => (
        <li key={c.label}>
          <button
            type="button"
            onClick={() => onCite(c)}
            disabled={!c.resource_id}
            className="w-full rounded-md border-l-2 border-rule py-1.5 pr-2 pl-3 text-left text-sm hover:bg-sunken disabled:hover:bg-transparent"
          >
            <span className="font-medium text-accent">
              {c.resource_title}, page {c.page_number}
            </span>
            {!c.resource_id && <span className="text-muted"> (document deleted)</span>}
            <span className="mt-0.5 line-clamp-2 text-muted">{c.quote}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function Copilot({
  tutor,
  resource,
  page,
  selection,
  onClearSelection,
  onCite,
  onMakeCard,
  actions,
}: {
  tutor: Tutor;
  resource: Resource;
  page: number;
  selection: string;
  onClearSelection: () => void;
  onCite: (citation: Citation) => void;
  onMakeCard: (draft: CardDraft) => void;
  actions: ReactNode;
}) {
  const { data: config } = useQuery(configQuery);
  const [question, setQuestion] = useState("");
  const { data: me } = useQuery(meQuery);
  const [chosenMode, setMode] = useState<keyof typeof MODES | null>(null);
  const mode = chosenMode ?? me?.explanation_style ?? "standard";
  const [scope, setScope] = useState<keyof typeof SCOPES>("resource");
  const [chosenLanguage, setLanguage] = useState<keyof typeof LANGUAGES | null>(null);
  const language = chosenLanguage ?? me?.language ?? "en";
  const lastQuestion = useRef<HTMLParagraphElement>(null);
  const settled = useRef("");
  const { messages, live } = tutor;
  const hasAI = config?.ai !== "none";

  // Follow a new answer until its question reaches the top, then stay put so it can be read while it grows.
  const questionId = messages.findLast((m) => m.role === "user")?.id ?? "";
  useEffect(() => {
    const question = lastQuestion.current;
    if (!question || settled.current === questionId) return;
    void question.scrollIntoView({ block: "start" });
    const top = question.closest("[role=region]")!.getBoundingClientRect().top;
    if (question.getBoundingClientRect().top - top < 24) settled.current = questionId;
  }, [questionId, messages.length, live?.text]);

  const ask = (text: string, extra: Partial<ExplainRequest> = {}) =>
    void tutor.ask({
      question: text,
      mode,
      language,
      scope,
      page_number: page,
      selected_text: "",
      allow_general_knowledge: false,
      ...extra,
    });

  const submit = () => {
    const text = question.trim() || (selection ? "Explain this passage" : "");
    if (!text || live) return;
    ask(text, selection ? { scope: "selection", selected_text: selection } : {});
    setQuestion("");
    onClearSelection();
  };

  const draftFrom = (answer: Message, asked: string): CardDraft => {
    const source = answer.citations?.[0];
    const back = answer.content ? answer.content.replace(/\s*\[P\d+\]/g, "") : (source?.quote ?? "");
    return {
      subject_id: resource.subject_id,
      front: asked,
      back,
      source: source?.resource_id
        ? { resource_id: source.resource_id, title: source.resource_title, page: source.page_number, quote: source.quote }
        : undefined,
    };
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1 border-b border-border py-1 pr-2 pl-4">
        <h2 className="mr-auto font-semibold">Owl</h2>
        <IconButton label="New conversation" onClick={tutor.startNew} disabled={!messages.length}>
          <Plus aria-hidden className="size-5" />
        </IconButton>
        {actions}
      </div>

      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4" tabIndex={0} role="region" aria-label="Conversation">
        {config?.ai === "none" && (
          <p className="rounded-md bg-sunken p-3 text-sm">
            AI answers are not set up on this server. Owl can still find the passages that match your question.
          </p>
        )}
        {config?.ai === "demo" && (
          <p className="rounded-md bg-sunken p-3 text-sm">Demo mode: answers quote your document and no AI model is used.</p>
        )}
        {tutor.loading && <Skeleton label="Loading conversation" rows={2} />}
        {tutor.loadError && <ErrorNotice onRetry={() => void tutor.reload()}>{tutor.loadError.message}</ErrorNotice>}
        {!tutor.loading && !messages.length && !live && (
          <p className="text-muted">
            Ask about any topic in this document. You don&rsquo;t need to find the page or select any text first.
          </p>
        )}

        {messages.map((m, i) => {
          if (m.role === "user") {
            return (
              <p
                key={m.id}
                ref={m.id === questionId ? lastQuestion : undefined}
                className="ml-8 scroll-mt-4 rounded-md bg-primary-soft px-3 py-2 whitespace-pre-wrap"
              >
                {m.content}
              </p>
            );
          }
          const asked = messages[i - 1]?.content ?? "";
          const last = i === messages.length - 1 && !live;
          return (
            <article key={m.id} aria-label="Answer">
              <p className="mb-2 text-sm font-medium text-accent">{LABELS[m.evidence]}</p>
              {!!m.missing_terms.length && (
                <p className="mb-2 text-sm text-muted">Not found in your material: {m.missing_terms.join(", ")}.</p>
              )}
              {m.content ? (
                <Markdown citations={m.citations} onCite={onCite}>
                  {m.content}
                </Markdown>
              ) : (
                m.evidence === "insufficient" && (
                  <p>Owl searched and found nothing about this. Try other words, or search more widely.</p>
                )
              )}
              {!!m.citations?.length && <Sources citations={m.citations} onCite={onCite} />}
              <div className="mt-3 flex flex-wrap gap-2">
                {m.content && <ReadAloud text={m.content} language={language} />}
                {m.evidence !== "insufficient" && (
                  <Button className="px-3 lg:min-h-9" onClick={() => onMakeCard(draftFrom(m, asked))}>
                    <Layers aria-hidden className="size-4" /> Make flashcard
                  </Button>
                )}
                {last && m.evidence === "insufficient" && scope !== "subject" && (
                  <Button className="px-3 lg:min-h-9" onClick={() => ask(asked, { scope: "subject" })}>
                    Search the whole subject
                  </Button>
                )}
                {last && config?.ai === "live" && (m.evidence === "insufficient" || m.evidence === "weak") && (
                  <Button className="px-3 lg:min-h-9" onClick={() => ask(asked, { allow_general_knowledge: true })}>
                    Use general knowledge
                  </Button>
                )}
              </div>
            </article>
          );
        })}

        {live && (
          <article aria-label="Answer in progress" aria-busy>
            {live.text ? (
              <Markdown citations={live.citations} onCite={onCite}>
                {live.text}
              </Markdown>
            ) : (
              <p className="animate-pulse text-sm text-muted">
                {live.citations.length && hasAI ? `Reading ${live.citations.length} passages` : "Searching your document"}
              </p>
            )}
          </article>
        )}
        {/* Announce only the outcome. Reading out every streamed word would be unusable. */}
        <p role="status" className="sr-only">
          {live ? "Owl is answering" : messages.at(-1)?.role === "assistant" ? "Answer ready" : ""}
        </p>
        {tutor.error && (
          <ErrorNotice onRetry={tutor.failed ? () => void tutor.ask(tutor.failed!) : undefined}>{tutor.error}</ErrorNotice>
        )}
      </div>

      <form
        className="space-y-2 border-t border-border p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {selection && (
          <div className="flex items-start gap-2 border-l-2 border-rule pl-3 text-sm">
            <p className="line-clamp-2 flex-1 text-muted">Selected: {selection}</p>
            <button type="button" className="min-h-6 font-medium text-primary hover:underline" onClick={onClearSelection}>
              Clear
            </button>
          </div>
        )}
        {hasAI && (
          <div className="flex gap-2">
            <Choice label="Explanation style" value={mode} options={MODES} onChange={setMode} />
            <Choice label="Answer language" value={language} options={LANGUAGES} onChange={setLanguage} />
          </div>
        )}
        <div className="flex items-end gap-2">
          <textarea
            aria-label="Your question"
            rows={2}
            maxLength={2000}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            placeholder={selection ? "Ask about the selected text" : "Explain deadlocks from this document"}
            className="control resize-none"
          />
          {!live && <Dictate language={language} onText={(said) => setQuestion((q) => `${q} ${said}`.trim().slice(0, 2000))} />}
          {live ? (
            <Button aria-label="Stop answering" onClick={tutor.stop}>
              <Square aria-hidden className="size-4" />
            </Button>
          ) : (
            <Button type="submit" variant="primary" aria-label="Ask" disabled={!question.trim() && !selection}>
              <ArrowUp aria-hidden className="size-5" />
            </Button>
          )}
        </div>
        {!selection && (
          <div className="flex items-center gap-2 text-sm text-muted">
            <span className="shrink-0">Search in</span>
            <Choice label="Where to search" value={scope} options={SCOPES} onChange={setScope} />
          </div>
        )}
      </form>
    </div>
  );
}
