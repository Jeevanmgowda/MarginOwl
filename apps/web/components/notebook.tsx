import { useMutation, useQuery } from "@tanstack/react-query";
import type { Schemas } from "@marginowl/api-client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { api, unwrap, type Resource, type Subject } from "@/lib/api";
import { loadNotes } from "@/lib/offline";
import { CardDialog, type CardDraft } from "./card-dialog";
import { Markdown } from "./markdown";
import { Button, ConfirmDelete, ErrorNotice, Field, Skeleton } from "./ui";

type Props = { subjects: Subject[]; docs: Resource[] };
type Note = Schemas["Notebook"];
const latest = (n: Note) => n.versions[n.versions.length - 1]!;
const href = (id: string) => "/study?tool=notes&note=" + id;

export function Notebook(props: Props) {
  const query = useQuery({ queryKey: ["notes"], queryFn: loadNotes });
  const params = useSearchParams();
  const selected = params.get("note");
  const note = query.data?.find(n => n.id === selected);
  const detail = useQuery({
    queryKey: ["notes", selected],
    queryFn: () => unwrap(api.GET("/api/v1/notes/{note_id}", { params: { path: { note_id: selected! } } })),
    enabled: !!note,
  });
  if (query.error && !query.data) return <ErrorNotice onRetry={() => void query.refetch()}>{query.error.message}</ErrorNotice>;
  if (!query.data) return <Skeleton />;
  return <div className="grid min-w-0 gap-6 md:grid-cols-[13rem_minmax(0,1fr)]">
    {query.error && <div className="md:col-span-2"><ErrorNotice onRetry={() => void query.refetch()}>{query.error.message}</ErrorNotice></div>}
    {selected && detail.error && detail.data && <div className="md:col-span-2"><ErrorNotice onRetry={() => void detail.refetch()}>{detail.error.message}</ErrorNotice></div>}
    <nav aria-label="Notes" className="min-w-0">
      <Link href="/study?tool=notes" className="inline-flex min-h-11 items-center font-medium text-primary underline">New note</Link>
      {query.data.map(n => <Link className="block break-words border-b border-border py-3 hover:underline aria-[current=page]:font-semibold"
        key={n.id} aria-current={n.id === selected ? "page" : undefined} href={href(n.id)}>{latest(n).title}</Link>)}
    </nav>
    {selected && !note ? <p>That note is no longer available.</p> :
      selected && detail.error && !detail.data ? <ErrorNotice onRetry={() => void detail.refetch()}>{detail.error.message}</ErrorNotice> :
        selected && !detail.data ? <Skeleton /> :
          <Editor key={selected} {...props} notes={query.data} note={selected ? detail.data : undefined} />}
  </div>;
}

function Editor({ note, notes, subjects, docs }: Props & { note?: Note; notes: Note[] }) {
  const original = note && latest(note);
  const [subject, setSubject] = useState(original?.subject_id ?? subjects[0]!.id);
  const [title, setTitle] = useState(original?.title ?? "");
  const [body, setBody] = useState(original?.body ?? "");
  const [resource, setResource] = useState(original?.resource_id ?? "");
  const [page, setPage] = useState(original?.page ?? 1);
  const [revision, setRevision] = useState(original?.revision ?? 0);
  const [links, setLinks] = useState(original?.links ?? []);
  const [confirm, setConfirm] = useState(false);
  const [card, setCard] = useState<CardDraft | null>(null);
  const linked = docs.find(d => d.id === resource);
  const validLinks = links.filter(id => id !== note?.id && notes.some(n => n.id === id));
  const backlinks = notes.filter(n => note && latest(n).links.includes(note.id));
  const save = useMutation({
    mutationFn: async () => {
      const input = { subject_id: subject, title, body, revision, links: validLinks, resource_id: linked?.id ?? null, page };
      return note ? unwrap(api.PUT("/api/v1/notes/{note_id}", { params: { path: { note_id: note.id } }, body: input })) :
        unwrap(api.POST("/api/v1/notes", { body: input }));
    },
    onSuccess: saved => {
      setRevision(latest(saved).revision);
      if (!note) window.location.assign(href(saved.id));
    },
  });
  const remove = useMutation({
    mutationFn: () => unwrap(api.DELETE("/api/v1/notes/{note_id}", { params: { path: { note_id: note!.id } } })),
    onSuccess: () => window.location.assign("/study?tool=notes"),
  });
  return <>
  <form className="min-w-0 space-y-4" onChange={() => { if (!save.isPending) save.reset(); }} onSubmit={e => { e.preventDefault(); save.mutate(); }}>
    <Field label="Subject"><select className="control" disabled={!!note} value={subject} onChange={e => { setSubject(e.target.value); setResource(""); }}>
      {subjects.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
    </select></Field>
    <Field label="Title"><input className="control" required value={title} onChange={e => setTitle(e.target.value)} maxLength={120} /></Field>
    <Field label="Markdown"><textarea className="control" rows={8} maxLength={30000} required value={body} onChange={e => setBody(e.target.value)} /></Field>
    {body && <details><summary className="cursor-pointer font-medium">Preview</summary><Markdown preserveCitations>{body}</Markdown></details>}
    <Field label="Cite a document"><select className="control" value={resource} onChange={e => { setResource(e.target.value); setPage(1); }}>
      <option value="">No citation</option>
      {docs.filter(d => d.subject_id === subject).map(d => <option key={d.id} value={d.id}>{d.title}</option>)}
    </select></Field>
    {linked && <>
      <Field label="Page"><input type="number" value={page || ""} required min={1} max={linked.page_count ?? undefined}
        className="control" onChange={e => setPage(Number(e.target.value))} /></Field>
      <Link className="break-words text-primary underline" href={`/read/${linked.id}?page=${page}`}>{linked.title}, page {page}</Link>
    </>}
    {resource && !linked && <p>The cited document is unavailable. Saving removes that citation.</p>}
    {notes.some(n => n.id !== note?.id) && <fieldset><legend>Link notes ({validLinks.length} of 50)</legend>
      {notes.filter(n => n.id !== note?.id).map(n => {
        const checked = validLinks.includes(n.id);
        return <label key={n.id} className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            checked={checked}
            disabled={!checked && validLinks.length >= 50}
            onChange={e => setLinks(e.target.checked ? [...validLinks, n.id] : validLinks.filter(id => id !== n.id))}
          />
          <span className="min-w-0 break-words">{latest(n).title}</span>
        </label>;
      })}
    </fieldset>}
    <Button type="submit" busy={save.isPending} variant="primary">Save note</Button>{" "}
    {save.error && <ErrorNotice>{save.error.message}</ErrorNotice>}
    {save.isSuccess && <p role="status">Note saved.</p>}
    {note && <>
      <Button onClick={() => setCard({ subject_id: subject, front: title, back: body.slice(0, 8000),
        source: linked && { resource_id: linked.id, title: linked.title, page, quote: "" } })}>Make a flashcard</Button>{" "}
      <Button onClick={() => setConfirm(true)}>Delete note</Button>
      <ConfirmDelete title="Delete this note?" description="All its revisions will be deleted." open={confirm}
        onClose={() => setConfirm(false)} action="Delete permanently" mutation={remove} />
      <h2 className="font-semibold">Backlinks</h2>
      {backlinks.length ? backlinks.map(n => <Link className="block break-words text-primary underline" key={n.id} href={href(n.id)}>{latest(n).title}</Link>) : <p>No links here yet.</p>}
      <details><summary className="cursor-pointer font-semibold">Revision history ({note.versions.length})</summary>
        {note.versions.slice().reverse().map(v => <article className="space-y-2 border-b border-border py-4" key={v.revision}>
          <h3 className="break-words">{v.title} · {new Date(v.saved).toLocaleString()}</h3>
          <Markdown preserveCitations>{v.body}</Markdown>
          <Button onClick={() => { setTitle(v.title); setBody(v.body); setLinks(v.links); setResource(v.resource_id ?? ""); setPage(v.page); setRevision(current => Math.max(current, latest(note).revision)); save.reset(); }}>Load revision {v.revision} into editor</Button>
        </article>)}
      </details>
    </>}
  </form>
  <CardDialog draft={card} onClose={() => setCard(null)} />
  </>;
}
