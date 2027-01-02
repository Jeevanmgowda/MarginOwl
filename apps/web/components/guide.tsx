import { useMutation, useQuery } from "@tanstack/react-query";
import type { Schemas } from "@marginowl/api-client";
import { useRef, useState } from "react";
import { api, unwrap, type Resource } from "@/lib/api";
import { configQuery, masteryQuery, meQuery } from "@/lib/queries";
import { SourceLink } from "./source-link";
import { Button, ErrorNotice, Field } from "./ui";
import { Dictate, ReadAloud } from "./voice";

type Request = Schemas["GuideIn"];
const ask = (body: Request) => unwrap(api.POST("/api/v1/study/guide", { body }));

export function SuggestLink({ data }: { data: Schemas["ConceptDetailOut"] }) {
  const { concept, needs } = data;
  const config = useQuery(configQuery);
  const me = useQuery(meQuery);
  const concepts = useQuery(masteryQuery);
  const suggest = useMutation({ mutationFn: ask, meta: { quiet: true } });
  const candidate = concepts.data?.concepts.find(c => c.id === suggest.data?.suggested);
  const accept = useMutation({
    mutationFn: (id: string) => unwrap(api.PUT("/api/v1/learning/concepts/{concept_id}/needs", {
      params: { path: { concept_id: concept.id } }, body: { needs: [...new Set([...needs,id])] },
    })),
    onSuccess: () => suggest.reset(),
  });
  if (!concept.source_resource_id || !me.data || !config.data || config.data.ai === "none" ||
    !concepts.data?.concepts.some(c => c.subject_id === concept.subject_id && c.id !== concept.id && !needs.includes(c.id))) return null;
  return <div className="mt-4 space-y-2">
    <Button busy={suggest.isPending} onClick={() => {
      accept.reset();
      suggest.mutate({ mode: "link", concept_id: concept.id, topic: concept.name,
        explanation: "", resources: [concept.source_resource_id!], language: me.data.language });
    }}>Suggest a prerequisite</Button>
    {suggest.error && <ErrorNotice>{suggest.error.message}</ErrorNotice>}
    {suggest.data && <div className="space-y-2 bg-sunken p-3">
      {candidate && !needs.includes(candidate.id) ? <>
        <p className="break-words font-semibold">{config.data.ai === "demo" ? "Demo" : "AI"} suggestion · {candidate.name}</p>
        <p className="break-words">{suggest.data.feedback.reason}</p>
        {suggest.data.sources.slice(0,1).map(p => <SourceLink key={p.label} resourceId={p.resource_id} title={p.resource_title} page={p.page_number} quote={p.quote} />)}
        <Button busy={accept.isPending} onClick={() => accept.mutate(candidate.id)}>Confirm prerequisite</Button>
      </> : <p>No new prerequisite found.</p>}{" "}
      <Button onClick={() => suggest.reset()}>Dismiss</Button>
      {accept.error && <ErrorNotice>{accept.error.message}</ErrorNotice>}
    </div>}
  </div>;
}

export function Guide({ docs, mode, language }: { docs: Resource[]; mode: "teach" | "compare"; language: Request["language"] }) {
  const tutor = useMutation({ mutationFn: ask, meta: { quiet: true } });
  const [first, setFirst] = useState<(Request & { question: string }) | null>(null);
  const teach = mode === "teach";
  const [chosen, setChosen] = useState(language);
  const spoken = useRef<HTMLTextAreaElement>(null); // the field that is open for writing
  const addSpoken = (said: string) => {
    const field = spoken.current;
    if (field) field.value = `${field.value} ${said}`.trim().slice(0, field.maxLength);
  };
  const answer = tutor.data;
  const sources = answer?.sources ?? [];
  return <div className="space-y-6">
    <p className="text-muted">{teach ? "Teach the topic as if I were a classmate. Include an example. Each step uses one AI answer." :
      "Choose two to four documents. With AI enabled, a comparison uses one answer. Otherwise you can compare the excerpts yourself."}</p>
    <form className="space-y-4" onChange={() => { if (!first && !tutor.isPending) tutor.reset(); }} onSubmit={e => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      const request: Request = first ? { ...first, clarification: String(form.get("follow")) } : {
        mode, topic: String(form.get("topic")), resources: form.getAll("source").map(String),
        language: form.get("language") as Request["language"], explanation: String(form.get("explanation") ?? ""),
      };
      tutor.mutate(request, { onSuccess: result => {
        if (result.feedback.question) setFirst({ ...request, question: result.feedback.question });
      }});
    }}>
      <fieldset className="space-y-3" disabled={!!first || tutor.isPending}>
        <Field label="Topic"><input name="topic" className="control" required maxLength={120} /></Field>
        <Field label="Feedback language"><select className="control" name="language" value={chosen} onChange={e => setChosen(e.target.value as Request["language"])}>
          <option value="en">English</option><option value="kn">ಕನ್ನಡ</option><option value="hi">हिन्दी</option>
        </select></Field>
        {teach ? <Field label="Source document"><select className="control" name="source">
          {docs.map(d => <option key={d.id} value={d.id}>{d.title}</option>)}
        </select></Field> : <fieldset><legend>Documents</legend>{docs.map(d =>
          <label key={d.id} className="flex min-h-11 items-center gap-2"><input type="checkbox" name="source" value={d.id} />
            <span className="min-w-0 break-words">{d.title}</span></label>)}</fieldset>}
        {teach && <Field label="Your explanation"><textarea ref={first ? undefined : spoken} name="explanation" rows={6} className="control" required maxLength={6000} /></Field>}
      </fieldset>
      {first && <Field label={first.question}><textarea ref={spoken} required name="follow" rows={4} className="control" maxLength={2000} /></Field>}
      {first && <ReadAloud text={first.question} language={chosen} />}{" "}
      {teach && <Dictate language={chosen} onText={addSpoken} />}{" "}
      <Button type="submit" variant="primary" busy={tutor.isPending}>{first ? "Get feedback" : teach ? "Ask me a question" : "Compare"}</Button>{" "}
      {first && <Button disabled={tutor.isPending} onClick={() => { setFirst(null); tutor.reset(); }}>Start over</Button>}
    </form>
    {tutor.error && <ErrorNotice>{tutor.error.message}</ErrorNotice>}
    {answer && <section aria-live="polite" className="space-y-4">
      {!!answer.missing.length && <p className="break-words">No matching passage in {answer.missing.join(", ")}. Try a more specific term.</p>}
      {!answer.feedback.question && !!Object.keys(answer.feedback).length && <>
        <h2 className="font-serif text-2xl">AI feedback · ungraded</h2>
        <ReadAloud text={Object.entries(answer.feedback).map(([key, text]) => `${key}. ${text}`).join("\n")} language={chosen} />
        {Object.entries(answer.feedback).map(([key,text]) => <div key={key} className="border-l-2 border-rule pl-4">
          <h3 className="font-semibold capitalize">{key}</h3><p className="break-words whitespace-pre-wrap">{text}</p>
        </div>)}
      </>}
      <div className="grid gap-5 sm:grid-cols-2">
        {[...new Set(sources.map(p => p.resource_id))].map(id => <div key={id} className="space-y-4">
          {sources.filter(p => p.resource_id === id).map(p => <article key={p.label} className="break-words">
            <blockquote className="font-serif">[{p.label}] {p.quote}</blockquote>
            <SourceLink resourceId={id} page={p.page_number} title={p.resource_title} quote={p.quote} />
          </article>)}
        </div>)}
      </div>
    </section>}
  </div>;
}
