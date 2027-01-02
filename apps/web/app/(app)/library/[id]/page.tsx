"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Camera, CircleCheck, Download, FileText, Loader2, Pencil, Trash2, Upload } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { PhotoDialog } from "@/components/photo-dialog";
import { SavedPassages } from "@/components/saved-passages";
import { SubjectDialog } from "@/components/subject-dialog";
import { Button, ConfirmDelete, ErrorNotice, IconButton, LinkButton, Skeleton } from "@/components/ui";
import { api, unwrap, type Resource } from "@/lib/api";
import { daysUntil, fileSize, inDays, plural, shortDate } from "@/lib/format";
import { canKeep, dropDocument, keepDocument } from "@/lib/offline";
import { configQuery, isPending, resourcesQuery, savedDocumentsQuery, subjectsQuery } from "@/lib/queries";
import { useTitle } from "@/lib/use-title";

function ResourceRow({ resource: r }: { resource: Resource }) {
  const [confirming, setConfirming] = useState(false);
  const path = { params: { path: { resource_id: r.id } } };
  const remove = useMutation({
    mutationFn: () => unwrap(api.DELETE("/api/v1/resources/{resource_id}", path)),
    onSuccess: () => setConfirming(false),
  });
  const retry = useMutation({ mutationFn: () => unwrap(api.POST("/api/v1/resources/{resource_id}/retry", path)) });
  const { data: canSave } = useQuery({ queryKey: ["local", "can-keep"], queryFn: canKeep });
  const { data: documents } = useQuery(savedDocumentsQuery);
  const saved = !!documents?.some((d) => d.id === r.id);
  const keep = useMutation({ mutationFn: () => (saved ? dropDocument(r.id) : keepDocument(r)) });
  const readable = r.status === "ready" || r.status === "partial";
  const working = isPending(r.status);
  return (
    <li className="flex items-start gap-3 py-3">
      {working ? (
        <Loader2 aria-hidden className="mt-1 size-5 shrink-0 animate-spin text-accent" />
      ) : (
        <FileText aria-hidden className={`mt-1 size-5 shrink-0 ${readable ? "text-accent" : "text-error"}`} />
      )}
      <div className="min-w-0 flex-1">
        {readable ? (
          <Link href={`/read/${r.id}`} className="font-medium break-words underline-offset-4 hover:underline">
            {r.title}
          </Link>
        ) : (
          <span className="font-medium break-words">{r.title}</span>
        )}
        <p className="text-sm text-muted" role={working ? "status" : undefined}>
          {readable && `${plural(r.page_count ?? 0, "page")}, ${fileSize(r.size_bytes)}${saved ? ", saved on this device" : ""}`}
          {r.status === "queued" && "Waiting to be read"}
          {r.status === "processing" && "Reading the pages"}
          {r.status === "failed" && "Could not be read"}
        </p>
        {r.status_detail && <p className="mt-1 text-sm">{r.status_detail}</p>}
        {keep.error && <p role="alert" className="mt-1 text-sm text-error">{keep.error.message}</p>}
        {retry.error && <p className="mt-1 text-sm text-error">{retry.error.message}</p>}
        {r.can_retry && (
          <Button className="mt-2" busy={retry.isPending} onClick={() => retry.mutate()}>
            {r.waiting_pages ? "Read more pages" : "Try again"}
          </Button>
        )}
      </div>
      {readable && canSave && (
        <IconButton
          label={saved ? `Remove ${r.title} from this device` : `Save ${r.title} for reading offline`}
          disabled={keep.isPending}
          onClick={() => keep.mutate()}
        >
          {keep.isPending ? (
            <Loader2 aria-hidden className="size-4 animate-spin" />
          ) : saved ? (
            <CircleCheck aria-hidden className="size-4 text-accent" />
          ) : (
            <Download aria-hidden className="size-4" />
          )}
        </IconButton>
      )}
      <IconButton label={`Delete ${r.title}`} onClick={() => setConfirming(true)}>
        <Trash2 aria-hidden className="size-4" />
      </IconButton>
      <ConfirmDelete
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Delete this document?"
        description={`${r.title} and its conversations will be deleted for good. Flashcards and quizzes made from it are kept.`}
        action="Delete document"
        mutation={remove}
      />
    </li>
  );
}

export default function SubjectPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const subjects = useQuery(subjectsQuery);
  const resources = useQuery(resourcesQuery);
  const { data: config } = useQuery(configQuery);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [photographing, setPhotographing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const subject = subjects.data?.find((s) => s.id === id);
  useTitle(subject?.name ?? "Subject");

  const upload = useMutation({
    mutationFn: async (files: File[]) => {
      const errors: string[] = [];
      for (const file of files) {
        const limit = config?.max_upload_bytes;
        if (limit && file.size > limit) {
          errors.push(`${file.name}: over the ${fileSize(limit)} limit.`);
          continue;
        }
        const form = new FormData();
        form.set("subject_id", id);
        form.set("file", file);
        // The generated type describes the fields, but the browser has to send the form itself.
        const call = api.POST("/api/v1/resources", { body: form as never, bodySerializer: (body) => body });
        await unwrap(call).catch((e: Error) => errors.push(`${file.name}: ${e.message}`));
      }
      await resources.refetch();
      if (errors.length) throw new Error(errors.join(" "));
    },
  });
  const remove = useMutation({
    mutationFn: () => unwrap(api.DELETE("/api/v1/subjects/{subject_id}", { params: { path: { subject_id: id } } })),
    onSuccess: () => router.replace("/library"),
  });

  const error = subjects.error ?? resources.error;
  if (error) {
    const retry = () => [subjects, resources].forEach((q) => void q.refetch());
    return <ErrorNotice onRetry={retry}>{error.message}</ErrorNotice>;
  }
  if (!subjects.data || !resources.data) return <Skeleton label="Loading subject" />;
  if (!subject) {
    return (
      <>
        <h1 className="font-serif text-3xl font-semibold">Subject not found</h1>
        <p className="my-3 text-muted">It may have been deleted.</p>
        <LinkButton href="/library">Back to library</LinkButton>
      </>
    );
  }
  const mine = resources.data.filter((r) => r.subject_id === id);
  const start = (files: FileList | null) => files?.length && upload.mutate([...files]);

  return (
    <>
      <div className="flex items-start justify-between gap-2">
        <h1 className="min-w-0 font-serif text-3xl font-semibold break-words">{subject.name}</h1>
        <div className="flex">
          <IconButton label="Edit subject" onClick={() => setEditing(true)}>
            <Pencil aria-hidden className="size-4" />
          </IconButton>
          <IconButton label="Delete subject" onClick={() => setConfirming(true)}>
            <Trash2 aria-hidden className="size-4" />
          </IconButton>
        </div>
      </div>
      <p className="mt-1 text-muted">
        {subject.exam_date
          ? `Exam on ${shortDate(subject.exam_date)} (${inDays(daysUntil(subject.exam_date)).toLowerCase()})`
          : "No exam date set"}
        {" · "}
        <Link href={`/cards?subject=${id}`} className="text-primary underline underline-offset-4">
          {plural(subject.card_count, "flashcard")}
        </Link>
      </p>

      <section
        aria-label="Upload"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (!upload.isPending) start(e.dataTransfer.files);
        }}
        className={`my-6 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-md border border-dashed p-4 transition-colors ${dragging ? "border-primary bg-primary-soft" : "border-strong"}`}
      >
        <input
          ref={input}
          type="file"
          accept=".pdf,.docx,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation"
          multiple
          hidden
          onChange={(e) => {
            start(e.target.files);
            e.target.value = "";
          }}
        />
        <Button variant="primary" busy={upload.isPending} onClick={() => input.current?.click()}>
          {!upload.isPending && <Upload aria-hidden className="size-4" />}
          {upload.isPending ? "Uploading" : "Upload files"}
        </Button>
        {config?.text_recognition && (
          <Button onClick={() => setPhotographing(true)}>
            <Camera aria-hidden className="size-4" /> Add photos
          </Button>
        )}
        <p className="text-sm text-muted">
          <span className="hidden md:inline">Or drop files here. </span>
          PDF, Word (.docx) or PowerPoint (.pptx), up to {fileSize(config?.max_upload_bytes ?? 25 * 1024 * 1024)}.
        </p>
      </section>
      {upload.error && <ErrorNotice>{upload.error.message}</ErrorNotice>}

      <h2 className="mt-8 font-semibold">Documents</h2>
      {mine.length ? (
        <ul className="mt-2 divide-y divide-border border-y border-border">
          {mine.map((r) => (
            <ResourceRow key={r.id} resource={r} />
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-muted">Nothing here yet. Upload a document to start asking questions about it.</p>
      )}

      <SavedPassages subjectId={id} />

      <PhotoDialog subjectId={id} open={photographing} onClose={() => setPhotographing(false)} />
      <SubjectDialog open={editing} onClose={() => setEditing(false)} subject={subject} />
      <ConfirmDelete
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Delete this subject?"
        description={`This permanently deletes ${plural(mine.length, "document")}, ${plural(subject.card_count, "flashcard")}, saved passages and all quizzes and review history in ${subject.name}.`}
        action="Delete subject"
        mutation={remove}
      />
    </>
  );
}
