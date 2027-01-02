import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import type { Schemas } from "@marginowl/api-client";
import { api, unwrap, type Quiz, type Resource, type Subject } from "@/lib/api";
import { Button, ErrorNotice, Field, LinkButton, Margin, Skeleton } from "./ui";

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function ExamForm({ docs }: { docs: Resource[] }) {
  const router = useRouter();
  const params = useSearchParams(); // a topic from a past paper
  const [book, setBook] = useState(docs.find(d => d.id === params.get("resource")) ?? docs[0]!);
  const [kind, setKind] = useState<Quiz["kind"]>("multiple_choice");
  const written = kind === "written";
  const make = useMutation({
    mutationFn: (f: FormData) => unwrap(api.POST("/api/v1/quizzes", { body: {
      resource_id: book.id, scope: "topic", topic: String(f.get("syllabus")), kind, written: kind === "mixed" ? Number(f.get("written")) : null,
      count: Number(f.get("count")), time_limit: Number(f.get("time")),
      exam: { marks: Number(f.get("marks")), penalty: Number(f.get("penalty")), syllabus: String(f.get("syllabus")),
        date: String(f.get("date")), difficulty: f.get("level") as Schemas["Exam"]["difficulty"], paper_id: String(f.get("paper")) || null },
    }})),
    onSuccess: result => { if (result.quiz) router.push("/quizzes/"+result.quiz.id); },
  });
  return <form className="grid gap-4 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); make.mutate(new FormData(e.currentTarget)); }}>
    <p className="text-muted sm:col-span-2">Uses one quiz. The number of supported questions can be lower than requested. Check the count before starting the timer.</p>
    <Field label="Source document"><select className="control" value={book.id} onChange={e => setBook(docs.find(d => d.id === e.target.value)!)}>
      {docs.map(d => <option key={d.id} value={d.id}>{d.title}</option>)}
    </select></Field>
    <Field label="Past paper for style (optional)"><select className="control" name="paper" key={book.id}>
      <option value="">No past paper</option>
      {docs.filter(d => d.subject_id === book.subject_id && d.id !== book.id).map(d => <option key={d.id} value={d.id}>{d.title}</option>)}
    </select></Field>
    <Field label="Syllabus topics"><input required className="control" maxLength={300} name="syllabus" defaultValue={params.get("topic") ?? ""} /></Field>
    <Field label="Exam date"><input type="date" name="date" className="control" required /></Field>
    <Field label="Question pattern"><select className="control" value={kind} onChange={e => setKind(e.target.value as Quiz["kind"])}>
      <option value="multiple_choice">Multiple choice</option><option value="written">Written answers</option><option value="mixed">Both</option>
    </select></Field>
    <Field label="Difficulty"><select name="level" defaultValue="standard" className="control">
      <option value="foundation">Foundation</option><option value="standard">Standard</option><option value="advanced">Advanced</option>
    </select></Field>
    <Field label="Questions"><input className="control" type="number" name="count" required defaultValue={5} min={1} max={written ? 5 : 15} /></Field>
    {kind === "mixed" && <Field label="Of these, written answers" hint="Each question is worth the same."><input className="control" type="number" name="written" required defaultValue={2} min={1} max={5} /></Field>}
    <Field label="Time limit in minutes"><input className="control" type="number" name="time" required defaultValue={30} min={1} max={180} /></Field>
    <Field label="Total marks"><input className="control" type="number" name="marks" required defaultValue={20} min={1} max={1000} /></Field>
    {!written && <Field label="Deduction per wrong choice"><input className="control" type="number" name="penalty" required defaultValue={0} step="0.01" min={0} max={100} /></Field>}
    <div className="space-y-3 sm:col-span-2">
      <Button type="submit" variant="primary" busy={make.isPending}>Generate exam</Button>
      {make.error && <ErrorNotice>{make.error.message}</ErrorNotice>}
      {make.data && !make.data.quiz && <p role="status">{make.data.covered ? "No new questions. Try a different topic." : "No matching syllabus material found."}</p>}
    </div>
  </form>;
}

export function Emergency({ subjects }: { subjects: Subject[] }) {
  const params = useSearchParams();
  const plan = useMutation({ meta: { quiet: true }, mutationFn: (f: FormData) =>
    unwrap(api.POST("/api/v1/study/emergency", { params: { query: { tz: zone() } }, body: {
      subject_id: String(f.get("subject")), deadline: new Date(String(f.get("end"))).toISOString(),
      block: Number(f.get("block")), pause: Number(f.get("pause")), minutes: Number(f.get("minutes")),
      sleep: String(f.get("sleep")), wake: String(f.get("wake")),
    }})) });
  return <div className="space-y-5">
    <p>Choose a deadline within 14 days. Priority topics get one block each. Sleep, breaks and shorter days in your plan stay protected. This schedule does not change your regular plan.</p>
    <form className="grid gap-4 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); plan.mutate(new FormData(e.currentTarget)); }}>
      <Field label="Subject"><select name="subject" defaultValue={params.get("subject") ?? undefined} className="control">
        {subjects.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select></Field>
      <Field label="Finish by"><input name="end" className="control" type="datetime-local" required defaultValue={params.get("date") ? params.get("date")+"T09:00" : ""} /></Field>
      <Field label="Sleep at"><input name="sleep" className="control" type="time" required defaultValue="22:30" /></Field>
      <Field label="Wake at"><input name="wake" className="control" type="time" required defaultValue="07:00" /></Field>
      <Field label="Available minutes per day"><input type="number" name="minutes" required min={5} max={1440} defaultValue={90} className="control" /></Field>
      <Field label="Focus minutes"><input type="number" name="block" required min={5} max={90} defaultValue={25} className="control" /></Field>
      <Field label="Break minutes"><input type="number" name="pause" required min={1} max={60} defaultValue={5} className="control" /></Field>
      <Button className="self-end" type="submit" variant="primary" busy={plan.isPending}>Schedule sessions</Button>
    </form>
    {plan.error && <ErrorNotice>{plan.error.message}</ErrorNotice>}
    {plan.data && <section className="space-y-4" aria-live="polite">
      <h2 className="font-serif text-2xl">Revision sessions</h2>
      {!plan.data.sessions.length && <p>No sessions fit. Check the subject materials, study time and deadline.</p>}
      {plan.data.sessions.map(s => <Margin key={s.start} note={new Date(s.start).toLocaleDateString()}>
        <p>{new Date(s.start).toLocaleTimeString()} – {new Date(s.end).toLocaleTimeString()}</p>
        <Link className="break-words text-primary underline" href={`/read/${s.topic.resource_id}?page=${s.topic.first_page}`}>{s.topic.chapter || s.topic.resource_title}</Link>
      </Margin>)}
      {!!plan.data.uncovered.length && <p className="break-words">Outside the available time or moved later · {plan.data.uncovered.join(", ")}</p>}
    </section>}
  </div>;
}

export function Forecast() {
  const query = useQuery({ queryKey: ["outlook",zone()], queryFn: () =>
    unwrap(api.GET("/api/v1/study/forecast", { params: { query: { tz: zone() } } })) });
  if (query.error) return <ErrorNotice onRetry={() => void query.refetch()}>{query.error.message}</ErrorNotice>;
  if (!query.data) return <Skeleton />;
  const { due, days, exams, measured, risks, sparse } = query.data;
  return <div className="space-y-6">
    <p>{due} due now. Estimates count the next scheduled review for each card, using {measured ? "your recent review pace" : "a starting estimate of 30 seconds per card"}.</p>
    {!!due && <LinkButton href="/review">Review now</LinkButton>}
    <Margin note="Next 14 days">
      <table className="w-full text-left text-sm tabular-nums">
        <thead><tr><th>Date</th><th>Cards</th><th>Minutes</th></tr></thead>
        <tbody>{days.map(d => <tr key={d.day} className="border-t border-border"><td className="py-2">{d.day}</td><td>{d.cards}</td><td>{d.minutes}</td></tr>)}</tbody>
      </table>
    </Margin>
    <Margin note="Before exams">
      {!exams.length && <p>Add an exam date to a subject to see its workload.</p>}
      {exams.map(e => <p key={e.day} className="break-words">{e.day} · {e.cards} cards · about {e.minutes} min</p>)}
    </Margin>
    <Margin note="Recall risk">
      <p>Concepts on the same pages as cards below your FSRS recall target. {sparse} cards have fewer than three unaided reviews and are excluded.</p>
      {!risks.length && <p className="mt-2 text-muted">No linked concepts to flag yet.</p>}
      {risks.map(r => <Link key={r.id} className="block py-2 text-primary underline" href={"/progress/concepts/"+r.id}>{r.name} · {r.cards} below target</Link>)}
    </Margin>
  </div>;
}
