"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Bars } from "@/components/bars";
import { Button, ErrorNotice, Field, Margin, Skeleton } from "@/components/ui";
import { api, unwrap } from "@/lib/api";
import { dateTime, plural } from "@/lib/format";
import { adminQuery, meQuery } from "@/lib/queries";
import { useTitle } from "@/lib/use-title";

const number = (n: number) => n.toLocaleString();

export default function AdminPage() {
  useTitle("Usage");
  const { data: me } = useQuery(meQuery);
  const [email, setEmail] = useState("");
  const { data, error, refetch } = useQuery({ ...adminQuery(email), enabled: !!me?.is_admin });
  const [saved, setSaved] = useState("");
  const control = useMutation({
    mutationFn: (body: { paused: boolean; monthly_token_ceiling: number | null }) => unwrap(api.PUT("/api/v1/admin/ai", { body })),
    onMutate: () => setSaved(""),
    onSuccess: () => setSaved("Saved."),
  });
  const block = useMutation({
    mutationFn: ({ id, ai_blocked }: { id: string; ai_blocked: boolean }) =>
      unwrap(api.PUT("/api/v1/admin/students/{student_id}", { params: { path: { student_id: id } }, body: { ai_blocked } })),
  });
  if (me && !me.is_admin) return <p>There is nothing here.</p>;
  if (error) return <ErrorNotice onRetry={() => void refetch()}>{error.message}</ErrorNotice>;
  if (!data) return <Skeleton label="Loading usage" />;
  const own = data.monthly_token_ceiling ?? null;
  return (
    <div className="space-y-10">
      <div>
        <h1 className="font-serif text-3xl font-semibold">Usage</h1>
        <p className="mt-1 max-w-prose text-muted">
          Amounts only. What students write, upload or ask is not shown here. Days and months are in UTC.
        </p>
      </div>

      <Margin note="This month">
        <h2 className="text-xl font-semibold wrap-anywhere tabular-nums">
          {number(data.tokens)} of {number(data.ceiling)} tokens
        </h2>
        <progress aria-label="Tokens used this month" value={Math.min(data.tokens, data.ceiling)} max={Math.max(1, data.ceiling)} className="mt-2 h-2 w-full max-w-md" />
        <p className="mt-2 text-sm text-muted">
          {data.provider === "none" ? "No AI provider is set up." : `${data.provider}, ${data.model}.`}{" "}
          {data.cost === null
            ? "Set the prices of the provider in the settings of the server to see an estimate of the cost."
            : `About ${data.cost.toFixed(2)} at the prices in the settings. The provider's bill is what counts.`}
        </p>
      </Margin>

      <Margin note="Controls">
        <h2 className="font-semibold">{data.paused ? "AI is paused for everyone" : "AI is on"}</h2>
        <p className="mt-1 mb-4 max-w-prose text-sm text-muted">
          A pause stops answers, suggested cards, quizzes and marking at once. Documents, reviews and notes go on. Embeddings for search are
          not counted or paused here.
        </p>
        <Button
          variant={data.paused ? "primary" : "danger"}
          busy={control.isPending}
          onClick={() => control.mutate({ paused: !data.paused, monthly_token_ceiling: own })}
        >
          {data.paused ? "Turn AI on again" : "Pause AI"}
        </Button>
        <form
          className="mt-5 flex max-w-lg flex-wrap items-end gap-3 border-t border-border pt-5 [&>label]:min-w-0"
          onSubmit={(e) => {
            e.preventDefault();
            const value = String(new FormData(e.currentTarget).get("ceiling"));
            control.mutate({ paused: data.paused, monthly_token_ceiling: value ? Number(value) : null });
          }}
        >
          <Field label="Tokens a month" hint={`Leave it empty to use ${number(data.default_ceiling)}, from the settings of the server.`}>
            <input key={own === null ? "default" : String(own)} name="ceiling" type="number" min={0} max={1_000_000_000_000} defaultValue={own ?? ""} className="control" />
          </Field>
          <Button type="submit" busy={control.isPending}>
            Save limit
          </Button>
        </form>
        <p role="status" className="mt-2 text-sm">
          {saved}
        </p>
        {control.error && <ErrorNotice>{control.error.message}</ErrorNotice>}
      </Margin>

      <Margin note="14 days">
        <h2 className="font-semibold">AI answers a day</h2>
        <Bars days={data.days.map((d) => ({ day: d.day, count: d.answers }))} describe={(n) => plural(n, "answer")} />
        <details>
          <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">All numbers</summary>
          <div className="overflow-x-auto" tabIndex={0} role="group" aria-label="Usage by day">
            <table className="w-full text-right text-sm tabular-nums">
              <thead className="text-muted">
                <tr>
                  {["Day", "Answers", "Cards", "Quizzes", "Pages recognised", "Tokens"].map((name, i) => (
                    <th key={name} className={`px-2 py-2 font-medium ${i ? "" : "text-left"}`}>
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.days.map((d) => (
                  <tr key={d.day} className="border-t border-border">
                    <th scope="row" className="px-2 py-2 text-left font-medium whitespace-nowrap">
                      {d.day}
                    </th>
                    {[d.answers, d.cards, d.quizzes, d.pages, d.tokens].map((n, i) => (
                      <td key={i} className="px-2">
                        {number(n)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </Margin>

      <Margin note="Students">
        <h2 className="font-semibold">
          {plural(data.students, "account")}
        </h2>
        <form
          role="search"
          className="mt-3 flex max-w-lg flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setEmail(String(new FormData(e.currentTarget).get("email")).trim());
          }}
        >
          <Field label="Find by email">
            <input name="email" type="search" maxLength={320} className="control" />
          </Field>
          <Button type="submit">Find</Button>
        </form>
        <p role="status" className="mt-3 text-sm text-muted">
          {email
            ? `${plural(data.top.length, "match", "matches")} for “${email}”.`
            : "Most AI use this month first, and everyone who is blocked. Up to 100 are listed."}
        </p>
        <ul className="divide-y divide-border">
          {data.top.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3">
              <div className="min-w-0">
                <p className="font-medium wrap-anywhere">{x.email}</p>
                <p className="text-sm text-muted tabular-nums">
                  {number(x.tokens)} tokens · {plural(x.requests, "request")}
                  {x.last_used && ` · last ${dateTime(x.last_used)}`}
                  {x.ai_blocked && " · AI blocked"}
                </p>
              </div>
              <Button busy={block.isPending && block.variables.id === x.id} onClick={() => block.mutate({ id: x.id, ai_blocked: !x.ai_blocked })}>
                {x.ai_blocked ? "Allow AI" : "Block AI"}
                <span className="sr-only"> for {x.email}</span>
              </Button>
            </li>
          ))}
        </ul>
        {block.error && <ErrorNotice>{block.error.message}</ErrorNotice>}
      </Margin>

      <Margin note="Documents">
        <p className="tabular-nums">
          {Object.entries(data.documents)
            .map(([status, n]) => `${number(n)} ${status}`)
            .join(" · ") || "No documents yet."}
        </p>
      </Margin>
    </div>
  );
}
