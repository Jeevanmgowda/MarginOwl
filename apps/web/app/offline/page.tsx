"use client";

import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { DocumentReader } from "@/components/reader";
import { Shell } from "@/components/shell";
import { ErrorNotice, Skeleton } from "@/components/ui";
import { savedDocumentsQuery } from "@/lib/queries";

function SavedDocuments() {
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

function OfflinePage() {
  const id = useSearchParams().get("doc");
  if (id) return <DocumentReader id={id} />;
  return (
    <Shell>
      <SavedDocuments />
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
