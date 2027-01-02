import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { api, unwrap, type AppConfig, type Resource, type Subject } from "@/lib/api";
import { plural } from "@/lib/format";
import { papersQuery } from "@/lib/queries";
import { Button, ErrorNotice, Field, LinkButton, Margin, Skeleton } from "./ui";

/** Topics of past papers, counted. AI lists the questions, and the server keeps those whose text is on the page. */
export function Papers({ docs, subjects, ai }: { docs: Resource[]; subjects: Subject[]; ai: AppConfig["ai"] }) {
  const query = useQuery(papersQuery);
  const read = useMutation({
    mutationFn: (resource_id: string) => unwrap(api.POST("/api/v1/papers/{resource_id}", { params: { path: { resource_id } } })),
  });
  const forget = useMutation({
    mutationFn: (resource_id: string) => unwrap(api.DELETE("/api/v1/papers/{resource_id}", { params: { path: { resource_id } } })),
  });
  if (query.error) return <ErrorNotice onRetry={() => void query.refetch()}>{query.error.message}</ErrorNotice>;
  if (!query.data) return <Skeleton label="Loading past papers" />;
  const { papers, topics } = query.data;
  const used = new Set(papers.map((p) => p.resource_id));
  const left = docs.filter((d) => !used.has(d.id));
  return (
    <div className="space-y-8">
      <p className="max-w-prose text-muted">
        Upload past exam papers to your library first. Each one you read here uses one AI answer. What came up before can hint at what
        matters, but it does not predict the next exam.
      </p>
      {ai === "demo" && <p className="rounded-md bg-sunken p-3 text-sm">Demo mode: the first sentence of each page stands for a question.</p>}
      {ai === "none" ? (
        <p>Set up an AI provider to read more papers.</p>
      ) : (
        !!left.length && (
          <form
            className="max-w-lg space-y-4 rounded-r-lg border-l-2 border-rule bg-surface p-4 sm:p-5"
            onSubmit={(e) => {
              e.preventDefault();
              read.mutate(String(new FormData(e.currentTarget).get("paper")));
            }}
          >
            <Field label="Past paper">
              <select name="paper" className="control">
                {left.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
            </Field>
            <Button type="submit" variant="primary" busy={read.isPending}>
              {read.isPending ? "Reading the paper" : "Find its questions"}
            </Button>
          </form>
        )
      )}
      {(read.error ?? forget.error) && <ErrorNotice>{(read.error ?? forget.error)!.message}</ErrorNotice>}

      {subjects
        .filter((s) => topics.some((t) => t.subject_id === s.id))
        .map((s) => {
          const count = papers.filter((p) => p.subject_id === s.id).length;
          return (
            <Margin key={s.id} note={plural(count, "paper")}>
              <h2 className="font-semibold">Topics in {s.name}</h2>
              <ul className="divide-y divide-border">
                {topics
                  .filter((t) => t.subject_id === s.id)
                  .map((t) => (
                    <li key={t.topic} className="py-4">
                      <p className="font-medium break-words">{t.topic}</p>
                      <p className="text-sm text-muted tabular-nums">
                        In {t.papers} of {plural(count, "paper")} · {plural(t.questions, "question")}
                        {t.without_marks < t.questions && ` · ${t.marks} marks`}
                        {!!t.without_marks && t.without_marks < t.questions && ` (${t.without_marks} without printed marks)`}
                      </p>
                      <div className="flex flex-wrap items-center gap-x-5">
                        {t.found ? (
                          <>
                            <Link href={`/read/${t.found.resource_id}?page=${t.found.page}`} className="inline-flex min-h-11 items-center text-sm break-words text-accent underline underline-offset-4">
                              {t.found.title}, page {t.found.page}
                            </Link>
                            <Link
                              href={`/study?${new URLSearchParams({ tool: "exam", topic: t.topic, resource: t.found.resource_id })}`}
                              className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4"
                            >
                              Practise this<span className="sr-only">: {t.topic}</span>
                            </Link>
                          </>
                        ) : (
                          <p className="py-2 text-sm text-muted">Not found in your documents when the paper was read.</p>
                        )}
                      </div>
                    </li>
                  ))}
              </ul>
            </Margin>
          );
        })}

      {!!papers.length && (
        <Margin note="Papers">
          <h2 className="font-semibold">Questions found</h2>
          {papers.map((p) => (
            <details key={p.resource_id} className="border-b border-border py-1">
              <summary className="min-h-11 cursor-pointer py-2.5 font-medium break-words">
                {p.title} · {plural(p.questions.length, "question")}
              </summary>
              {p.pages_read < p.page_count && (
                <p className="text-sm">
                  Only the first {plural(p.pages_read, "page")} of {p.page_count} were read.
                </p>
              )}
              {!!p.left_out && (
                <p className="text-sm">
                  {plural(p.left_out, "question")} left out, because the text was not found on the page or the question limit was reached.
                </p>
              )}
              <ul className="my-2 space-y-3">
                {p.questions.map((q, i) => (
                  <li key={i} className="border-l-2 border-rule pl-3">
                    <p className="break-words">
                      {q.number && <strong className="font-semibold">{q.number} </strong>}
                      {q.quote}
                    </p>
                    <p className="text-sm text-muted">
                      {q.topic}
                      {q.marks !== null && ` · ${q.marks} marks`} ·{" "}
                      <Link href={`/read/${p.resource_id}?page=${q.page}`} className="text-accent underline underline-offset-4">
                        page {q.page}
                      </Link>
                    </p>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2 pb-3">
                {ai !== "none" && (
                  <Button busy={read.isPending && read.variables === p.resource_id} disabled={read.isPending} onClick={() => read.mutate(p.resource_id)}>
                    Read again<span className="sr-only"> {p.title}</span>
                  </Button>
                )}
                <Button disabled={forget.isPending} onClick={() => forget.mutate(p.resource_id)}>
                  Remove from past papers<span className="sr-only"> {p.title}</span>
                </Button>
              </div>
            </details>
          ))}
        </Margin>
      )}
      {!papers.length && !left.length && <LinkButton href="/library">Go to library</LinkButton>}
    </div>
  );
}
