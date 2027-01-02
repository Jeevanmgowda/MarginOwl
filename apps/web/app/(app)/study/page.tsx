"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowUpRight, BookOpenCheck, CalendarClock, ChartNoAxesCombined, History, Sigma, Timer, FileClock, ClipboardList, GitCompare, NotebookPen, Search, Waypoints } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Button, ErrorNotice, Field, LinkButton, Skeleton } from "@/components/ui";
import { Guide } from "@/components/guide";
import { FocusForm } from "@/components/focus-timer";
import { Papers } from "@/components/papers";
import { ExamForm, Emergency, Forecast } from "@/components/preparation";
import { api, unwrap } from "@/lib/api";
import { configQuery, meQuery, resourcesQuery, subjectsQuery } from "@/lib/queries";
import { useTitle } from "@/lib/use-title";

// Both need the formula library, which is a quarter of the script of this page.
const loading = () => <Skeleton />;
const Notebook = dynamic(() => import("@/components/notebook").then((m) => m.Notebook), { loading });
const Formula = dynamic(() => import("@/components/formula").then((m) => m.Formula), { loading });

const tools = [
  ["teach", "Reverse Classroom", "Explain an idea and answer a follow-up."],
  ["compare", "Compare resources", "Read different explanations side by side."],
  ["papers", "Past papers", "See which topics earlier exams asked about."],
  ["exam", "Practice exam", "Build a timed paper with your marking rules."],
  ["emergency", "Emergency revision", "Fit priority topics around sleep and breaks."],
  ["forecast", "Forgetting forecast", "See review time and lower-recall topics."],
  ["focus", "Focus session", "Read one document with a timer and breaks."],
  ["formula", "Formula workspace", "Write a derivation and get hints for the next step."],
  ["notes", "Smart notes", "Connect notes, cite pages and revisit revisions."],
  ["search", "Search everything", "Find notes, passages, cards and conversations."],
] as const;

const pages = [
  ["map", "Knowledge Map", "Explore concepts and see which topics to study first."],
  ["week", "Weekly replay", "Look back at a week and what is still open."],
] as const;

const toolIcons = {
  teach: BookOpenCheck,
  compare: GitCompare,
  papers: FileClock,
  exam: ClipboardList,
  emergency: CalendarClock,
  forecast: ChartNoAxesCombined,
  focus: Timer,
  formula: Sigma,
  notes: NotebookPen,
  search: Search,
};

const groups = [
  ["Read and organise", ["focus", "notes", "search"]],
  ["Understand a topic", ["teach", "compare", "formula"]],
  ["Prepare for exams", ["papers", "exam", "emergency"]],
  ["Review your learning", ["week", "forecast", "map"]],
] as const;

const directory = [...tools, ...pages];

function ToolDirectory() {
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const sections = groups.map(([name, keys]) => ({
    name,
    items: keys.flatMap((key) => directory.filter(([id, title, description]) =>
      key === id && [name, title, description].some((text) => text.toLowerCase().includes(term)))),
  }));
  const count = sections.reduce((sum, section) => sum + section.items.length, 0);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-5">
        <h1 className="font-serif text-3xl font-semibold">Study tools</h1>
        <label className="relative w-full sm:w-64">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
          <input type="search" aria-label="Filter study tools" placeholder="Filter study tools"
            className="control pl-10!" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
      </div>
      <p role="status" className={count ? "sr-only" : "text-muted"}>
        {count ? `${count} study tools` : "No tools match. Try a different word or clear the filter."}
      </p>
      <div className="grid items-start gap-x-8 gap-y-7 lg:grid-cols-2">
        {sections.map(({ name, items }) => items.length > 0 && (
          <section key={name}>
            <h2 className="mb-3 text-sm font-semibold text-muted">{name}</h2>
            <div className="divide-y divide-border rounded-r-lg border-l-2 border-rule bg-surface">
              {items.map(([key, title, description]) => {
                const page = key === "map" || key === "week";
                const Icon = key === "map" ? Waypoints : key === "week" ? History : toolIcons[key];
                return (
                  <Link key={key} href={page ? `/progress/${key}` : `/study?tool=${key}`}
                    className="owl-tool group flex items-start gap-3 px-3 py-4 transition-colors hover:bg-primary-soft focus-visible:bg-primary-soft sm:px-4">
                    <span className="grid size-9 shrink-0 place-items-center rounded-md bg-primary-soft text-primary">
                      <Icon aria-hidden className="size-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <h3 className="font-semibold group-hover:text-primary">{title}</h3>
                      <p className="mt-1 text-sm leading-5 text-muted">{description}</p>
                    </div>
                    <ArrowUpRight aria-hidden className="mt-1 size-4 shrink-0 text-muted group-hover:text-primary" />
                  </Link>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}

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
  useTitle(area?.[1] ?? "Study tools");
  const subjects = useQuery(subjectsQuery);
  const resources = useQuery(resourcesQuery);
  const config = useQuery(configQuery);
  const me = useQuery(meQuery);
  const error = subjects.error ?? resources.error ?? config.error ?? me.error;
  if (error) return <ErrorNotice onRetry={() => void Promise.all([subjects.refetch(), resources.refetch(), config.refetch(), me.refetch()])}>{error.message}</ErrorNotice>;
  if (!subjects.data || !resources.data || !config.data || !me.data) return <Skeleton label="Opening study tools" />;
  const docs = resources.data.filter(r => r.status === "ready" || r.status === "partial");
  const tool = area?.[0];
  const guided = tool === "teach" || tool === "compare" || tool === "exam" || tool === "formula";
  const provider = config.data.ai;
  return <div className="space-y-5">
    {!area ? <ToolDirectory /> : <>
      <header className="border-b border-border pb-4">
        <Link href="/study" className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-primary hover:underline">
          <ArrowLeft aria-hidden className="size-4" /> All study tools
        </Link>
        <h1 className="font-serif text-3xl font-semibold">{area[1]}</h1>
      </header>
      {guided && provider === "demo" && <p className="bg-sunken p-3 text-sm">Demo mode uses examples. Feedback is illustrative.</p>}
      {tool === "forecast" ? <Forecast /> : tool === "search" ? <SearchForm /> :
        !subjects.data.length ? <LinkButton href="/library">Create a subject first</LinkButton> :
        tool === "notes" ? <Notebook subjects={subjects.data} docs={docs} /> :
        docs.length < (tool === "compare" ? 2 : 1) ? <LinkButton href="/library">{tool === "compare" ? "Add two documents to compare" : "Add a document first"}</LinkButton> :
        tool === "emergency" ? <Emergency subjects={subjects.data} /> :
        tool === "focus" ? <FocusForm docs={docs} /> :
        tool === "formula" ? <Formula docs={docs} ai={provider} language={me.data.language} /> :
        tool === "papers" ? <Papers docs={docs} subjects={subjects.data} ai={provider} /> :
        provider === "none" && tool !== "compare" ? <p>Set up an AI provider to use this tool.</p> :
        tool === "exam" ? <ExamForm docs={docs} /> :
        <Guide key={tool} docs={docs} mode={tool === "compare" ? "compare" : "teach"} language={me.data.language} />}
    </>}
  </div>;
}

export default function Page() {
  return <Suspense fallback={<Skeleton />}><Workspace /></Suspense>;
}
