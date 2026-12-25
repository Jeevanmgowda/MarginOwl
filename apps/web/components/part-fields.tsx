import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { resourcesQuery } from "@/lib/queries";
import { Field } from "./ui";

const SCOPES = {
  resource: "The whole document",
  chapter: "One chapter",
  page: "One page",
  topic: "One topic",
} as const;
type Scope = keyof typeof SCOPES;

/** The document, and the part of it, that cards or a quiz are written from. A link can preset both. */
export function usePart() {
  const params = useSearchParams();
  const page = params.get("page");
  const resources = useQuery(resourcesQuery);
  const ready = resources.data?.filter((r) => r.status === "ready" || r.status === "partial");
  const [chosen, choose] = useState(params.get("resource") ?? "");
  const [scope, setScope] = useState<Scope>(page ? "chapter" : "resource");
  const resource = ready?.find((r) => r.id === chosen) ?? ready?.[0];
  const body = (form: FormData) => ({
    resource_id: resource!.id,
    scope,
    page_number: form.has("page_number") ? Number(form.get("page_number")) : null,
    topic: String(form.get("topic") ?? ""),
    count: Number(form.get("count")),
  });
  return { resources, ready, resource, choose, scope, setScope, page, body };
}

export function PartFields({ part, counts }: { part: ReturnType<typeof usePart>; counts: number[] }) {
  const { ready, resource, scope } = part;
  return (
    <>
      <Field label="Document">
        <select value={resource?.id} onChange={(e) => part.choose(e.target.value)} className="control">
          {ready?.map((r) => (
            <option key={r.id} value={r.id}>
              {r.title}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Part to cover">
        <select value={scope} onChange={(e) => part.setScope(e.target.value as Scope)} className="control">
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
            key={resource?.id}
            name="page_number"
            type="number"
            required
            min={1}
            max={resource?.page_count ?? undefined}
            defaultValue={part.page ?? resource?.last_page}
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
        <select name="count" defaultValue={counts.includes(10) ? 10 : counts[1]} className="control">
          {counts.map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
      </Field>
    </>
  );
}
