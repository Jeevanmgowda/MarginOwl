"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowUpRight, BookOpenCheck, CalendarClock, ChartNoAxesCombined, ClipboardList, GitCompare, NotebookPen, Search, Waypoints } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { Button, ErrorNotice, Field, LinkButton, Skeleton } from "@/components/ui";
import { Notebook } from "@/components/notebook";
import { Guide } from "@/components/guide";
import { ExamForm, Emergency, Forecast } from "@/components/preparation";
import { api, unwrap } from "@/lib/api";
import { configQuery, meQuery, resourcesQuery, subjectsQuery } from "@/lib/queries";

const tools = [
  ["teach", "Reverse Classroom", "Explain an idea and answer a follow-up."],
  ["compare", "Compare resources", "Read different explanations side by side."],
  ["exam", "Practice exam", "Build a timed paper with your marking rules."],
  ["emergency", "Emergency revision", "Fit priority topics around sleep and breaks."],
  ["forecast", "Forgetting forecast", "See review time and lower-recall topics."],
  ["notes", "Smart notes", "Connect notes, cite pages and revisit revisions."],
  ["search", "Search everything", "Find notes, passages, cards and conversations."],
] as const;

const toolIcons = {
  teach: BookOpenCheck,
  compare: GitCompare,
  exam: ClipboardList,
  emergency: CalendarClock,
  forecast: ChartNoAxesCombined,
  notes: NotebookPen,
  search: Search,
};

function SearchForm() {
  const results = useMutation({ meta: { quiet: true }, mutationFn: (q: string) =>
    unwrap(api.GET("/api/v1/study/search", { params: { query: { q } } })) });
  return <>
    <form className="space-y-3" onSubmit={e => {
      e.preventDefault();
      results.mutate(String(new FormData(e.currentTarget).get("words")));
    }}>
      <Field label="Words to find"><input name="words" type="search" maxLength={120} className="control" required /></Field>
      <Button type="submit" variant="primary" busy={results.isPending}>Search</Button>
    </form>
    {results.error && <ErrorNotice>{results.error.message}</ErrorNotice>}
    {!results.data?.length && results.data && <p>No matches. Try a shorter phrase.</p>}
    <ul className="divide-y divide-border">{results.data?.map((hit,i) => (
      <li key={i} className="py-3 break-words">
        <span className="block text-sm text-muted">{hit.kind}</span>
        <Link className="text-primary underline" href={hit.kind === "Note" ? `/study?tool=notes&note=${hit.id}` :
          hit.kind === "Flashcard" ? `/cards?card=${hit.id}` :
          `/read/${hit.id}${hit.page ? "?page="+hit.page : "?conversation=1"}`}>{hit.text}</Link>
      </li>
    ))}</ul>
  </>;
}

function Workspace() {
  const params = useSearchParams();
  const area = tools.find(([key]) => key === params.get("tool"));
  const subjects = useQuery(subjectsQuery);
  const resources = useQuery(resourcesQuery);
  const config = useQuery(configQuery);
  const me = useQuery(meQuery);
  const error = subjects.error ?? resources.error ?? config.error ?? me.error;
  if (error) return <ErrorNotice onRetry={() => void Promise.all([subjects.refetch(), resources.refetch(), config.refetch(), me.refetch()])}>{error.message}</ErrorNotice>;
  if (!subjects.data || !resources.data || !config.data || !me.data) return <Skeleton label="Opening study tools" />;
  const docs = resources.data.filter(r => r.status === "ready" || r.status === "partial");
  const tool = area?.[0];
  const guided = tool === "teach" || tool === "compare" || tool === "exam";
  const provider = config.data.ai;
  return <div className="space-y-5">
    {area && <Link href="/study" className="text-primary underline">All study tools</Link>}
    <h1 className="font-serif text-3xl font-semibold">{area?.[1] ?? "Study tools"}</h1>
    {!area ? <div className="grid gap-4 sm:grid-cols-2">
      {[...tools, ["map", "Knowledge Map", "Explore concepts and see which topics to study first."] as const].map(([key, title, description]) => {
        const Icon = key === "map" ? Waypoints : toolIcons[key];
        return (
          <Link key={key} href={key === "map" ? "/progress/map" : `/study?tool=${key}`}
            className="owl-tool group flex gap-3 rounded-r-md border-l-2 border-rule bg-surface p-4 transition-colors hover:bg-primary-soft">
            <Icon aria-hidden className="mt-0.5 size-5 shrink-0 text-primary" />
            <div className="flex-1">
              <h2 className="font-semibold group-hover:underline">{title}</h2>
              <p className="mt-1 text-sm leading-relaxed text-muted">{description}</p>
            </div>
            <ArrowUpRight aria-hidden className="size-4 shrink-0 text-muted group-hover:text-primary" />
          </Link>
        );
      })}
    </div> : <>
      {guided && provider === "demo" && <p className="bg-sunken p-3 text-sm">Demo mode uses examples. Feedback is illustrative.</p>}
      {tool === "forecast" ? <Forecast /> : tool === "search" ? <SearchForm /> :
        !subjects.data.length ? <LinkButton href="/library">Create a subject first</LinkButton> :
        tool === "notes" ? <Notebook subjects={subjects.data} docs={docs} /> :
        docs.length < (tool === "compare" ? 2 : 1) ? <LinkButton href="/library">{tool === "compare" ? "Add two documents to compare" : "Add a document first"}</LinkButton> :
        tool === "emergency" ? <Emergency subjects={subjects.data} /> :
        provider === "none" && tool !== "compare" ? <p>Set up an AI provider to use this tool.</p> :
        tool === "exam" ? <ExamForm docs={docs} /> :
        <Guide key={tool} docs={docs} mode={tool === "compare" ? "compare" : "teach"} language={me.data.language} />}
    </>}
  </div>;
}

export default function Page() {
  return <Suspense fallback={<Skeleton />}><Workspace /></Suspense>;
}
