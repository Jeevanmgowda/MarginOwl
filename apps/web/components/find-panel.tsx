"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useOnline } from "./offline";
import { useState } from "react";
import { api, unwrap, type Resource } from "@/lib/api";
import { plural } from "@/lib/format";
import type { Place } from "@/lib/highlight";
import { marksQuery } from "@/lib/queries";
import { Button, Dialog, ErrorNotice, IconButton, Skeleton } from "./ui";

const row = "block min-h-11 w-full min-w-0 flex-1 rounded-md px-2 py-2 text-left text-sm hover:bg-sunken";

function Results({ resource, words, onOpen }: { resource: Resource; words: string; onOpen: (page: number, place: Place) => void }) {
  const search = useQuery({
    queryKey: ["search", resource.id, words],
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/resources/{resource_id}/search", {
          params: { path: { resource_id: resource.id }, query: { q: words } },
        }),
      ),
  });
  if (search.error) return <ErrorNotice onRetry={() => void search.refetch()}>{search.error.message}</ErrorNotice>;
  if (!search.data) return <Skeleton label="Searching" rows={2} />;
  const { hits, total_pages } = search.data;
  return (
    <section aria-label="Search results">
      <p role="status" className="text-sm text-muted">
        {total_pages
          ? `Found on ${plural(total_pages, "page")}.${hits.length < total_pages ? ` Showing the first ${hits.length}.` : ""}`
          : `No page contains “${words}”. Try a single word, or ask Owl about the topic.`}
        {resource.status === "partial" && ` ${resource.status_detail}`}
      </p>
      <ul className="mt-2 divide-y divide-border">
        {hits.map((hit) => (
          <li key={hit.page_number}>
            <button type="button" className={row} onClick={() => onOpen(hit.page_number, { quote: words, all: true })}>
              <span className="font-medium text-accent">Page {hit.page_number}</span>
              {hit.matches > 1 && <span className="text-muted">, {plural(hit.matches, "match", "matches")}</span>}
              <span className="mt-0.5 line-clamp-2 break-words text-muted">
                {hit.before}
                <strong className="font-semibold text-text">{hit.match}</strong>
                {hit.after}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Search inside one document, and the student's bookmarks and highlights in it. */
export function FindPanel({
  resource,
  open,
  onClose,
  onOpen,
}: {
  resource: Resource;
  open: boolean;
  onClose: () => void;
  onOpen: (page: number, place?: Place) => void;
}) {
  const online = useOnline();
  const [words, setWords] = useState("");
  const marks = useQuery(marksQuery(resource.id));
  const remove = useMutation({
    mutationFn: (id: string) =>
      unwrap(api.DELETE("/api/v1/highlights/{highlight_id}", { params: { path: { highlight_id: id } } })),
  });
  const { bookmarks = [], highlights = [] } = marks.data ?? {};
  return (
    <Dialog open={open} onClose={onClose} title="Find and marks">
      {online && <form
        role="search"
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setWords(String(new FormData(e.currentTarget).get("words")).trim());
        }}
      >
        <input
          name="words"
          type="search"
          aria-label="Find in this document"
          placeholder="Find in this document"
          required
          minLength={2}
          maxLength={200}
          defaultValue={words}
          onChange={(e) => !e.target.value && setWords("")} // back to the bookmarks and highlights below
          className="control min-w-0"
        />
        <Button type="submit" variant="primary">
          Find
        </Button>
      </form>}
      <div className="mt-4 space-y-6">
        {online && words && <Results resource={resource} words={words} onOpen={onOpen} />}
        {marks.error && <ErrorNotice onRetry={() => void marks.refetch()}>{marks.error.message}</ErrorNotice>}
        {remove.error && <ErrorNotice>{remove.error.message}</ErrorNotice>}
        {marks.data && !bookmarks.length && !highlights.length && (!online || !words) && (
          <p className="text-sm text-muted">
            Bookmark a page from the toolbar, or select text and choose Highlight. Both will be listed here.
          </p>
        )}
        {!!bookmarks.length && (
          <section aria-labelledby="bookmarks-heading">
            <h3 id="bookmarks-heading" className="font-semibold">
              Bookmarks
            </h3>
            <ul className="mt-1 flex flex-wrap gap-2">
              {bookmarks.map((page) => (
                <li key={page}>
                  <Button onClick={() => onOpen(page)}>Page {page}</Button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {!!highlights.length && (
          <section aria-labelledby="highlights-heading">
            <h3 id="highlights-heading" className="font-semibold">
              Highlights
            </h3>
            <ul className="mt-1 divide-y divide-border">
              {highlights.map((h) => (
                <li key={h.id} className="flex items-start gap-1">
                  <button type="button" className={row} onClick={() => onOpen(h.page_number, { quote: h.quote, start: h.start })}>
                    <span className="font-medium text-accent">Page {h.page_number}</span>
                    <span className="mt-0.5 line-clamp-2 break-words">{h.quote}</span>
                  </button>
                  <IconButton
                    label={`Delete highlight on page ${h.page_number}: ${h.quote.slice(0, 40)}`}
                    disabled={!online || remove.isPending}
                    onClick={() => remove.mutate(h.id)}
                  >
                    <Trash2 aria-hidden className="size-4" />
                  </IconButton>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Dialog>
  );
}
