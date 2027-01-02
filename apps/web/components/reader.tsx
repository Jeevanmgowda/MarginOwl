"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Bookmark, BookmarkCheck, ChevronLeft, ChevronRight, ImagePlus, Maximize2, Minimize2, Search, Sparkles, Undo2, X, ZoomIn, ZoomOut } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Dialog as RadixDialog } from "radix-ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CardDialog, type CardDraft } from "@/components/card-dialog";
import { Copilot } from "@/components/copilot";
import { FocusTimer } from "@/components/focus-timer";
import { FindPanel } from "@/components/find-panel";
import { useOnline } from "@/components/offline";
import { PictureDialog, type PictureDraft } from "@/components/picture-dialog";
import { Button, ErrorNotice, IconButton, LinkButton, Owl, Skeleton } from "@/components/ui";
import { api, unwrap, type Citation, type Resource } from "@/lib/api";
import { plural } from "@/lib/format";
import { selectedText, type Place } from "@/lib/highlight";
import { keepPosition, setBookmark, syncDocuments } from "@/lib/offline";
import { cardsQuery, fileQuery, marksQuery, resourceQuery } from "@/lib/queries";
import { useReadingTime } from "@/lib/use-reading-time";
import { useMediaQuery } from "@/lib/use-media-query";
import { useTutor } from "@/lib/use-tutor";
import { useTitle } from "@/lib/use-title";

const PdfPage = dynamic(() => import("@/components/pdf-page"), { ssr: false });
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const PANEL = { min: 320, max: 640, step: 40 };

function Reader({ resource }: { resource: Resource }) {
  const params = useSearchParams();
  const router = useRouter();
  const queryClient = useQueryClient();
  const linkedPage = Number(params.get("page")) || null;
  const linkedCard = params.get("card");
  const { data: cards } = useQuery({ ...cardsQuery, enabled: !!linkedCard });
  const file = useQuery(fileQuery(resource.id));
  const tutor = useTutor(resource.id);
  const online = useOnline();

  const [count, setCount] = useState(resource.page_count ?? 1);
  const clamp = (n: number) => Math.min(Math.max(1, Math.trunc(n) || 1), count);
  const [page, setPage] = useState(() => clamp(linkedPage ?? resource.last_page));
  // Set while the student is looking at a source. The saved position stays where they were reading.
  const [returnTo, setReturnTo] = useState<number | null>(
    linkedPage && linkedPage !== resource.last_page ? resource.last_page : null,
  );
  const [place, setPlace] = useState<Place | null>(() => {
    const quote = queryClient.getQueryData<string>(["cited", resource.id, linkedPage]);
    return quote ? { quote } : null;
  });
  const [placeFound, setPlaceFound] = useState<boolean | null>(null);
  const [zoom, setZoom] = useState(2);
  const [width, setWidth] = useState(0);
  const [open, setOpen] = useState(() => params.has("conversation"));
  const [expanded, setExpanded] = useState(false);
  const [panel, setPanel] = useState(400);
  const [selected, setSelected] = useState<{ text: string; start: number | null }>({ text: "", start: null });
  const [finding, setFinding] = useState(false);
  const [asking, setAsking] = useState("");
  const [draft, setDraft] = useState<CardDraft | null>(null);
  const [pictureDraft, setPictureDraft] = useState<PictureDraft | null>(null);
  const [notice, setNotice] = useState("");
  const wide = useMediaQuery("(min-width: 1024px)");
  const canvas = useRef<HTMLDivElement>(null);

  const linkedQuote = linkedCard && page === linkedPage ? cards?.find((c) => c.id === linkedCard)?.source_quote : null;
  const target = useMemo(() => place ?? (linkedQuote ? { quote: linkedQuote } : null), [place, linkedQuote]);

  const marks = useQuery(marksQuery(resource.id));
  // Not the whole of marks.data: a new list redraws the text, which would clear the selection when a bookmark changes.
  const saved = marks.data?.highlights;
  const highlights = useMemo(() => saved?.filter((h) => h.page_number === page) ?? [], [saved, page]);
  const bookmarked = !!marks.data?.bookmarks.includes(page);
  useEffect(() => {
    if (!online || !navigator.onLine || !("indexedDB" in window)) return;
    void syncDocuments().then(() => queryClient.invalidateQueries({ queryKey: marksQuery(resource.id).queryKey }))
      .catch(() => setNotice("Saved documents could not sync. Reconnect to try again."));
  }, [online, queryClient, resource.id]);
  const bookmark = useMutation({
    mutationFn: ({ page, on }: { page: number; on: boolean }) => setBookmark(resource.id, page, on),
    onSuccess: (_, { page, on }) => {
      setNotice(on ? `Page ${page} bookmarked.` : `Bookmark removed from page ${page}.`);
      return queryClient.invalidateQueries({ queryKey: marksQuery(resource.id).queryKey }); // stay busy until it shows
    },
    onError: (e) => setNotice(e.message),
  });
  const highlight = useMutation({
    mutationFn: (body: { page_number: number; start: number; quote: string }) =>
      unwrap(api.POST("/api/v1/resources/{resource_id}/highlights", { params: { path: { resource_id: resource.id } }, body })),
    onSuccess: () => {
      document.getSelection()?.removeAllRanges();
      setNotice("Highlight saved.");
    },
    onError: (e) => setNotice(e.message),
  });

  const picture = useMutation({
    meta: { quiet: true },
    mutationFn: async () => (await import("@/components/pdf-page")).pagePicture(file.data!, page),
    onSuccess: (blob) =>
      setPictureDraft({ subject_id: resource.subject_id, page: { picture: blob, resource_id: resource.id, title: resource.title, number: page } }),
    onError: () => setNotice("This page could not be turned into a picture."),
  });

  useReadingTime(resource.id, page);
  const focusing = params.has("focus"); // only the page and its navigation

  const showPage = (target: number, place: Place | null) => {
    setPage(clamp(target));
    setPlace(place);
    setPlaceFound(null);
    setSelected({ text: "", start: null }); // the browser does not report that the selected text is gone
  };

  // Turning a page means reading on from here, so the position is saved again.
  const go = (target: number) => {
    setReturnTo(null);
    showPage(target, null);
    canvas.current?.scrollTo({ top: 0 });
  };

  /** Look something up without losing the place where the student was reading. */
  const visit = (target: number, place: Place) => {
    if (returnTo === null && target !== page) setReturnTo(page);
    showPage(target, place);
  };

  const openCitation = (c: Citation) => {
    setExpanded(false);
    if (!wide) setOpen(false);
    if (c.resource_id && c.resource_id !== resource.id) {
      // Handed over in memory, because text from a document does not belong in a URL.
      queryClient.setQueryData(["cited", c.resource_id, c.page_number], c.quote);
      router.push(`/read/${c.resource_id}?page=${c.page_number}`);
      return;
    }
    visit(c.page_number, { quote: c.quote });
  };

  const unsavedPage = useRef<number | null>(null);
  const savePosition = useCallback(() => {
    const last_page = unsavedPage.current;
    if (last_page === null) return;
    unsavedPage.current = null;
    queryClient.setQueryData(resourceQuery(resource.id).queryKey, (r) => r && { ...r, last_page });
    void api
      .PUT("/api/v1/resources/{resource_id}/position", {
        params: { path: { resource_id: resource.id } },
        body: { page: last_page },
        keepalive: true, // lets the request finish when the tab is closing
      })
      .then(() => {
        void keepPosition(resource.id, last_page, true).catch(() => undefined);
        void queryClient.invalidateQueries({ queryKey: ["resources"], exact: true });
      })
      .catch(() => undefined); // already queued above; the position is a convenience, and the next page turn saves it again
  }, [resource.id, queryClient]);

  useEffect(() => {
    if (returnTo !== null) return;
    unsavedPage.current = page;
    // At once, because a page that is closing cannot finish a write.
    void keepPosition(resource.id, page).catch(() => undefined);
    const timer = setTimeout(savePosition, 500);
    return () => clearTimeout(timer);
  }, [page, resource.id, returnTo, savePosition]);

  useEffect(() => {
    window.addEventListener("pagehide", savePosition);
    return () => {
      window.removeEventListener("pagehide", savePosition);
      savePosition();
    };
  }, [savePosition]);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onSelection = () => {
      const selection = document.getSelection();
      const inPage = selection?.anchorNode && canvas.current?.contains(selection.anchorNode);
      const layer = canvas.current?.querySelector(".textLayer");
      const { text, start } = inPage && layer ? selectedText(selection, layer) : { text: "", start: null };
      setSelected({ text: text.slice(0, 4000), start });
    };
    document.addEventListener("selectionchange", onSelection);
    return () => document.removeEventListener("selectionchange", onSelection);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "/") {
        e.preventDefault();
        setOpen((v) => !v);
      }
      // The browser's own search sees one page. A second press inside the panel still opens it.
      if ((e.ctrlKey || e.metaKey) && e.key === "f" && !finding) {
        e.preventDefault();
        setFinding(true);
      }
      const typing = (e.target as HTMLElement).closest("input, textarea, select, button, [role=dialog], [role=separator]");
      if (typing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.key === "ArrowRight" && page < count) go(page + 1);
      if (e.key === "ArrowLeft" && page > 1) go(page - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const pageWidth = Math.min(width, 820) * ZOOMS[zoom]!;
  const resize = (value: number) => setPanel(Math.min(PANEL.max, Math.max(PANEL.min, value)));

  const copilot = (
    <Copilot
      tutor={tutor}
      resource={resource}
      page={page}
      selection={asking}
      onClearSelection={() => setAsking("")}
      onCite={openCitation}
      onMakeCard={setDraft}
      actions={
        <>
          {!wide && (
            <IconButton label={expanded ? "Shrink" : "Fill the screen"} onClick={() => setExpanded(!expanded)}>
              {expanded ? <Minimize2 aria-hidden className="size-5" /> : <Maximize2 aria-hidden className="size-5" />}
            </IconButton>
          )}
          <IconButton label="Close Owl" onClick={() => setOpen(false)}>
            <X aria-hidden className="size-5" />
          </IconButton>
        </>
      }
    />
  );

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex flex-wrap items-center gap-x-1 border-b border-border bg-surface px-1 pt-[env(safe-area-inset-top)] sm:flex-nowrap">
        <a
          href={online ? `/library/${resource.subject_id}` : "/offline"}
          aria-label={online ? "Back to subject" : "Back to saved documents"}
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-sunken"
        >
          <ArrowLeft aria-hidden className="size-5" />
        </a>
        <h1 className="min-w-0 flex-1 truncate text-sm font-medium">{resource.title}</h1>
        <IconButton
          label={bookmarked ? "Remove bookmark" : "Bookmark this page"}
          disabled={!marks.data || bookmark.isPending}
          onClick={() => bookmark.mutate({ page, on: !bookmarked })}
        >
          {bookmarked ? (
            <BookmarkCheck aria-hidden className="size-5 text-primary" />
          ) : (
            <Bookmark aria-hidden className="size-5" />
          )}
        </IconButton>
        {!focusing && <>
        <IconButton label="Find and marks" aria-keyshortcuts="Control+F" onClick={() => setFinding(true)}>
          <Search aria-hidden className="size-5" />
        </IconButton>
        <IconButton label="Make picture cards from this page" disabled={!online || !file.data || picture.isPending} onClick={() => picture.mutate()}>
          <ImagePlus aria-hidden className="size-5" />
        </IconButton>
        {online ? (
          <Link
            href={`/cards/suggest?resource=${resource.id}&page=${page}`}
            aria-label="Suggest flashcards"
            title="Suggest flashcards"
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-sunken"
          >
            <Sparkles aria-hidden className="size-5" />
          </Link>
        ) : (
          <IconButton label="Suggest flashcards" disabled>
            <Sparkles aria-hidden className="size-5" />
          </IconButton>
        )}
        </>}
        <div className="flex w-full flex-wrap items-center justify-center border-t border-border sm:w-auto sm:border-0">
          <IconButton label="Previous page" disabled={page <= 1} onClick={() => go(page - 1)}>
            <ChevronLeft aria-hidden className="size-5" />
          </IconButton>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              go(Number(new FormData(e.currentTarget).get("page")));
            }}
          >
            <input
              key={page}
              name="page"
              aria-label="Page number"
              inputMode="numeric"
              defaultValue={page}
              className="h-9 w-14 rounded-md border border-strong bg-surface text-center text-base tabular-nums sm:text-sm"
            />
          </form>
          <span className="px-2 text-sm whitespace-nowrap text-muted tabular-nums">of {count}</span>
          <IconButton label="Next page" disabled={page >= count} onClick={() => go(page + 1)}>
            <ChevronRight aria-hidden className="size-5" />
          </IconButton>
          <IconButton label="Zoom out" disabled={zoom === 0} onClick={() => setZoom(zoom - 1)}>
            <ZoomOut aria-hidden className="size-5" />
          </IconButton>
          <span className="w-11 text-center text-sm text-muted tabular-nums max-[359px]:hidden">{ZOOMS[zoom]! * 100}%</span>
          <IconButton label="Zoom in" disabled={zoom === ZOOMS.length - 1} onClick={() => setZoom(zoom + 1)}>
            <ZoomIn aria-hidden className="size-5" />
          </IconButton>
        </div>
      </header>
      {focusing && <FocusTimer work={Number(params.get("focus"))} rest={Number(params.get("rest"))} onEnd={() => router.replace(`/read/${resource.id}?page=${page}`)} />}

      <div className="relative flex min-h-0 flex-1">
        <main className="relative min-w-0 flex-1">
          {(returnTo !== null || placeFound === false) && (
            <div className="absolute inset-x-0 top-3 z-20 mx-auto flex w-fit max-w-[calc(100%-1.5rem)] flex-col items-center gap-1">
              {returnTo !== null && (
                <Button className="bg-surface shadow-raised" onClick={() => go(returnTo)}>
                  <Undo2 aria-hidden className="size-4" /> Back to page {returnTo}
                </Button>
              )}
              {target && placeFound === false && (
                <p role="status" className="rounded-md bg-surface px-3 py-1.5 text-sm shadow-raised">
                  The passage is on this page, but its exact place could not be highlighted.
                </p>
              )}
            </div>
          )}
          <div
            ref={canvas}
            className="h-full overflow-auto bg-sunken p-3 pb-28 sm:p-6 sm:pb-28"
            tabIndex={0}
            role="region"
            aria-label={`Page ${page}`}
          >
            {file.error && <ErrorNotice onRetry={() => void file.refetch()}>{file.error.message}</ErrorNotice>}
            {file.isPending && <Skeleton label="Downloading document" />}
            {file.data && width > 0 && (
              // As wide as the page from the start, so that nothing moves when it appears.
              <div className="mx-auto" style={{ width: pageWidth }}>
                <PdfPage
                  file={file.data}
                  page={page}
                  width={pageWidth}
                  target={target}
                  highlights={highlights}
                  onPageCount={setCount}
                  onTargetChecked={setPlaceFound}
                />
              </div>
            )}
          </div>

          {online && selected.text && (
            <div
              role="toolbar"
              aria-label="Selected text"
              // Keeps the browser from clearing the selection before the click arrives.
              onPointerDown={(e) => e.preventDefault()}
              className="absolute inset-x-0 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-20 mx-auto flex w-fit gap-1 rounded-md border border-border bg-surface p-1 shadow-raised"
            >
              <Button
                variant="ghost"
                onClick={() => {
                  setAsking(selected.text);
                  setOpen(true);
                }}
              >
                Explain
              </Button>
              {selected.start !== null && (
                <Button
                  variant="ghost"
                  busy={highlight.isPending}
                  onClick={() => highlight.mutate({ page_number: page, start: selected.start!, quote: selected.text })}
                >
                  Highlight
                </Button>
              )}
              <Button
                variant="ghost"
                onClick={() =>
                  setDraft({
                    subject_id: resource.subject_id,
                    front: "",
                    back: selected.text,
                    source: { resource_id: resource.id, title: resource.title, page, quote: selected.text.slice(0, 1000) },
                  })
                }
              >
                Make flashcard
              </Button>
            </div>
          )}
          {!online && (
            <p className="absolute inset-x-0 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-20 mx-auto w-fit max-w-[calc(100%-2rem)] rounded-md bg-surface px-4 py-3 text-sm shadow-raised">
              You are offline. Saved documents support bookmarks. Owl, search and new highlights need a connection.
            </p>
          )}
          {online && !open && !selected.text && !focusing && (
            <Button
              variant="primary"
              onClick={() => setOpen(true)}
              aria-keyshortcuts="Control+/"
              className="absolute right-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-20 min-h-13 rounded-full px-5 shadow-raised"
            >
              <Owl className="size-6" /> Ask Owl
            </Button>
          )}
          <p
            role="status"
            className={notice ? "absolute top-3 right-3 z-20 rounded-md bg-surface px-4 py-3 text-sm shadow-raised" : "sr-only"}
          >
            {notice}
          </p>
        </main>

        {wide && open && (
          <>
            <div
              role="separator"
              aria-label="Resize Owl panel"
              aria-orientation="vertical"
              aria-valuenow={panel}
              aria-valuemin={PANEL.min}
              aria-valuemax={PANEL.max}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") resize(panel + PANEL.step);
                if (e.key === "ArrowRight") resize(panel - PANEL.step);
              }}
              onPointerDown={(e) => {
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(window.innerWidth - e.clientX);
              }}
              // Thin to look at, and wide enough to grab.
              className="relative w-1.5 shrink-0 cursor-col-resize touch-none bg-border transition-colors after:absolute after:inset-y-0 after:-inset-x-2.5 after:z-10 hover:bg-primary"
            />
            <aside aria-label="Owl" className="shrink-0 bg-surface" style={{ width: panel }}>
              {copilot}
            </aside>
          </>
        )}
      </div>

      {!wide && (
        <RadixDialog.Root open={open} onOpenChange={setOpen}>
          <RadixDialog.Portal>
            <RadixDialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
            <RadixDialog.Content
              aria-describedby={undefined}
              className={`fixed inset-x-0 bottom-0 z-40 bg-surface shadow-raised transition-[height] duration-200 ${expanded ? "h-dvh pt-[env(safe-area-inset-top)]" : "h-[75dvh] rounded-t-xl"}`}
            >
              <RadixDialog.Title className="sr-only">Owl</RadixDialog.Title>
              {copilot}
            </RadixDialog.Content>
          </RadixDialog.Portal>
        </RadixDialog.Root>
      )}
      <CardDialog draft={draft} onClose={() => setDraft(null)} onSaved={() => setNotice("Flashcard saved. It is due for review now.")} />
      <PictureDialog
        draft={pictureDraft}
        onClose={() => setPictureDraft(null)}
        onSaved={(n) => setNotice(`${plural(n, "flashcard")} saved. Due for review now.`)}
      />
      <FindPanel
        resource={resource}
        open={finding}
        onClose={() => setFinding(false)}
        onOpen={(target, place) => {
          setFinding(false);
          if (!wide) setOpen(false);
          if (place) visit(target, place);
          else go(target);
        }}
      />
    </div>
  );
}

/** One document, from the server or from this device. */
export function DocumentReader({ id }: { id: string }) {
  const params = useSearchParams();
  const { data, error, refetch } = useQuery(resourceQuery(id));
  useTitle(data?.title ?? "Document");
  if (data && (data.status === "ready" || data.status === "partial")) {
    // The key gives each document, and each link into one, its own reading state.
    return <Reader key={`${id}?${params}`} resource={data} />;
  }
  return (
    <main className="mx-auto max-w-lg space-y-4 p-6">
      {error && <ErrorNotice onRetry={() => void refetch()}>{error.message}</ErrorNotice>}
      {data?.status === "failed" && <ErrorNotice>{data.status_detail}</ErrorNotice>}
      {data && data.status !== "failed" && <p role="status">{data.title} is still being read. It will open here when ready.</p>}
      {!data && !error && <Skeleton label="Opening document" />}
      {(data || error) && <LinkButton href={data ? `/library/${data.subject_id}` : "/library"}>Back to library</LinkButton>}
    </main>
  );
}
