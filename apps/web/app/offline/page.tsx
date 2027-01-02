"use client";

import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { DocumentReader } from "@/components/reader";
import { Shell } from "@/components/shell";
import { ErrorNotice, Skeleton } from "@/components/ui";
import { Markdown } from "@/components/markdown";
import { savedNotes, savedPlan } from "@/lib/offline";
import { savedDocumentsQuery } from "@/lib/queries";
import { useTitle } from "@/lib/use-title";

function SavedDocuments() {
  useTitle("Saved documents");
  const { data, error, refetch } = useQuery(savedDocumentsQuery);
  if (error) return <ErrorNotice onRetry={() => void refetch()}>{error.message}</ErrorNotice>;
  if (!data) return <Skeleton label="Loading saved documents" />;
  return (
    <>
      <h1 className="font-serif text-3xl font-semibold">Saved on this device</h1>
      <p className="mt-2 text-muted">
        {data.length
          ? "These documents open without a connection."
          : "Nothing is saved yet. Open a subject while you are online, and choose the download button next to a document."}
      </p>
      <ul className="mt-4 divide-y divide-border">
        {data.map((r) => (
          <li key={r.id}>
            {/* A full page load, because without a connection only that reaches the saved page. */}
            <a href={`/offline?doc=${r.id}`} className="block py-3 underline-offset-4 hover:underline">
              <span className="font-medium break-words">{r.title}</span>
              <span className="block text-sm text-muted">
                Page {r.last_page} of {r.page_count}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}

function SavedPlan() {
  useTitle("Saved study plan");
  const { data, isPending, error } = useQuery({ queryKey: ["local", "plan"], queryFn: async () => (await savedPlan()) ?? null });
  const documents = useQuery(savedDocumentsQuery);
  if (error) return <ErrorNotice>{error.message}</ErrorNotice>;
  if (isPending) return <Skeleton label="Loading saved study plan" />;
  const labels = { review: "Review flashcards", read: "Read", study: "Study", check: "Check a mix-up", test: "Take a quiz" };
  return (
    <>
      <h1 className="font-serif text-3xl font-semibold">Saved study plan</h1>
      {!data?.plan?.days.length ? (
        <p className="mt-2">Open your study plan online to save a copy here.</p>
      ) : (
        <>
          <p className="mt-2 text-muted">Saved {new Date(data.savedAt!).toLocaleString()}. Open the plan online for changes and quizzes.</p>
          {data.plan.days.map(({ day, tasks }) => (
            <section key={day} className="mt-6 border-l-2 border-rule pl-4">
              <h2 className="font-semibold">{new Date(day + "T12:00:00").toLocaleDateString(undefined, { dateStyle: "full" })}</h2>
              {!tasks.length && <p className="text-muted">Nothing planned</p>}
              <ul>{tasks.map(({ kind, minutes, topic }, i) => {
                const title = [labels[kind], topic?.subject, topic?.chapter || topic?.resource_title].filter(Boolean).join(" · ");
                const saved = topic && documents.data?.some((doc) => doc.id === topic.resource_id);
                const href = kind === "review" ? "/review" : saved && topic ? `/offline?doc=${topic.resource_id}&page=${topic.first_page}` : null;
                return (
                  <li className="break-words py-2" key={i}>
                    {href ? <a className="text-primary underline" href={href}>{title}</a> : title} · {minutes} min
                  </li>
                );
              })}</ul>
            </section>
          ))}
        </>
      )}
    </>
  );
}

function LocalNotes() {
  useTitle("Saved notes");
  const notes = useQuery({queryKey:["local","notes"],queryFn:savedNotes});
  if (notes.error) return <ErrorNotice>{notes.error.message}</ErrorNotice>;
  if (!notes.data) return <Skeleton />;
  return <section className="space-y-4"><h1 className="font-serif text-3xl">Saved notes</h1>
    {!notes.data.length && <p>Open Smart notes online to refresh this copy.</p>}
    {notes.data.map((n,i) => <details key={i}><summary className="cursor-pointer break-words">{n.title}</summary>
      <Markdown preserveCitations>{n.body}</Markdown></details>)}
  </section>;
}

function OfflinePage() {
  const params = useSearchParams();
  const id = params.get("doc");
  const plan = params.has("plan");
  if (id) return <DocumentReader id={id} />;
  return (
    <Shell>
      <a className="mb-4 inline-flex min-h-11 items-center text-primary underline" href={plan ? "/offline" : "/offline?plan=1"}>
        {plan ? "Saved documents" : "Saved study plan"}
      </a>
      <a className="ml-4 text-primary underline" href={params.has("notes") ? "/offline" : "/offline?notes=1"}>
        {params.has("notes") ? "Saved documents" : "Saved notes"}
      </a>
      {params.has("notes") ? <LocalNotes /> : plan ? <SavedPlan /> : <SavedDocuments />}
    </Shell>
  );
}

/** One page for every saved document, because the service worker can only keep pages that are the same for everybody. */
export default function Page() {
  return (
    <Suspense fallback={<Skeleton label="Loading saved documents" />}>
      <OfflinePage />
    </Suspense>
  );
}
