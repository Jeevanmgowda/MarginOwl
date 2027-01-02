"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Button, ErrorNotice, Field, LinkButton, Skeleton } from "@/components/ui";
import type { Concept } from "@/lib/api";
import { percent, plural } from "@/lib/format";
import { masteryQuery, mixupsQuery, subjectsQuery } from "@/lib/queries";
import { useMediaQuery } from "@/lib/use-media-query";
import { useTitle } from "@/lib/use-title";

type Edge = { prerequisite: string; concept: string };
const width = 212, height = 112, gap = 72, step = height + 18;

// Place each concept one column beyond its last prerequisite. Independent concepts share a column.
function layout(nodes: Concept[], edges: Edge[]) {
  const incoming = new Map(nodes.map(c => [c.id, 0]));
  const children = new Map<string, string[]>();
  for (const { prerequisite, concept } of edges) {
    const group = children.get(prerequisite) ?? [];
    group.push(concept);
    children.set(prerequisite, group);
    incoming.set(concept, incoming.get(concept)! + 1);
  }
  const queue = nodes.filter(c => !incoming.get(c.id)).map(c => c.id);
  const depth = new Map<string, number>();
  const rows: number[] = [];
  const positions = new Map<string, { x: number; y: number }>();
  for (const id of queue) {
    const col = depth.get(id) ?? 0;
    const row = rows[col] ?? 0;
    positions.set(id, { x: col * (width + gap), y: row * step });
    rows[col] = row + 1;
    for (const next of children.get(id) ?? []) {
      depth.set(next, Math.max(depth.get(next) ?? 0, col + 1));
      incoming.set(next, incoming.get(next)! - 1);
      if (!incoming.get(next)) queue.push(next);
    }
  }
  return { positions, w: rows.length * (width + gap) - gap, h: Math.max(1, ...rows) * step };
}

export default function KnowledgeMap() {
  useTitle("Knowledge Map");
  const mastery = useQuery(masteryQuery);
  const subjects = useQuery(subjectsQuery);
  const mixups = useQuery(mixupsQuery);
  const [subject, setSubject] = useState("");
  const [words, setWords] = useState("");
  const wide = useMediaQuery("(min-width: 1024px)");
  const [view, setView] = useState<"graph" | "list">();
  const [focus, setFocus] = useState("");
  const error = mastery.error ?? subjects.error;
  if (error) return <ErrorNotice onRetry={() => void Promise.all([mastery.refetch(), subjects.refetch()])}>{error.message}</ErrorNotice>;
  if (!mastery.data || !subjects.data) return <Skeleton label="Loading knowledge map" />;
  const { concepts, edges } = mastery.data;
  const names = new Map(subjects.data.map(s => [s.id, s.name]));
  const byId = new Map(concepts.map(c => [c.id, c]));
  const matches = concepts.filter(c => (!subject || c.subject_id === subject) &&
    [c.name, names.get(c.subject_id)].join(" ").toLowerCase().includes(words.trim().toLowerCase()));
  const ids = new Set(matches.map(c => c.id));
  const links = edges.filter(e => ids.has(e.prerequisite) && ids.has(e.concept));
  const graph = (view ?? (wide ? "graph" : "list")) === "graph";
  const { positions, w, h } = layout(matches, links);
  const node = (c: Concept) => {
    const count = mixups.data?.filter(m => m.concept_id === c.id && !["dismissed", "verified"].includes(m.status)).length ?? 0;
    const needs = edges.filter(e => e.concept === c.id).map(e => byId.get(e.prerequisite)?.name).filter(Boolean);
    return (
      <Link href={`/progress/concepts/${c.id}`} prefetch={false}
        title={c.name} onFocus={() => setFocus(c.id)} onBlur={() => setFocus("")}
        onMouseEnter={() => setFocus(c.id)} onMouseLeave={() => setFocus("")}
        className={`block rounded-lg border p-3 hover:border-primary focus-visible:border-primary ${graph ? "h-full bg-surface" : "border-transparent"}`}>
        <span className="block truncate text-xs text-muted">{names.get(c.subject_id)}</span>
        <span className={`font-semibold break-words ${graph ? "line-clamp-2" : "block"}`}>{c.name}</span>
        <span className="block text-sm text-accent">
          {c.estimate === null ? plural(c.answered, "answer") : `${percent(c.estimate)} estimate`}
          {count > 0 && ` · ${plural(count, "mix-up")}`}
        </span>
        {!!needs.length && <span className={graph ? "sr-only" : "block text-sm break-words text-muted"}>Needs first: {needs.join(", ")}</span>}
      </Link>
    );
  };
  return (
    <div className="min-w-0 space-y-5">
      <Link className="text-primary underline" href="/progress">Progress</Link>
      <h1 className="font-serif text-3xl font-semibold">Knowledge Map</h1>
      {mixups.error && <ErrorNotice onRetry={() => void mixups.refetch()}>{mixups.error.message}</ErrorNotice>}
      {!concepts.length ? (
        <div className="space-y-4 border-l-2 border-rule pl-4">
          <p>Submit a multiple-choice quiz to see the concepts it tests. Open a concept to add prerequisites.</p>
          <LinkButton href="/quizzes">Take a quiz</LinkButton>
        </div>
      ) : <>
        <div className="flex flex-wrap items-end gap-3 [&>label]:min-w-0 [&>label]:max-w-full">
          <Field label="Search concepts"><input type="search" className="control" value={words} onChange={e => setWords(e.target.value)} /></Field>
          <Field label="Subject"><select className="control" value={subject} onChange={e => setSubject(e.target.value)}>
            <option value="">All subjects</option>
            {subjects.data.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select></Field>
          <div className="flex gap-1">
            <Button className="transition-none!" aria-pressed={graph} variant={graph ? "primary" : undefined} onClick={() => setView("graph")}>Graph</Button>
            <Button className="transition-none!" aria-pressed={!graph} variant={!graph ? "primary" : undefined} onClick={() => setView("list")}>List</Button>
          </div>
        </div>
        <p role="status" className="text-sm text-muted">
          {matches.length ? plural(matches.length, "concept") : "No matches. Try another subject or a shorter search."}
          {graph && !!matches.length && (links.length ? " · Arrows point from a prerequisite to the concept that needs it." : " · No links in this view. Open a concept to add prerequisites.")}
        </p>
        {graph && !!matches.length ? (
          <div role="region" aria-label="Concept graph" tabIndex={0} className="max-h-[65vh] overflow-auto rounded-lg border border-border bg-sunken p-4">
            <div className="relative" style={{ width: w, height: h }}>
              <svg aria-hidden="true" width={w} height={h} className="absolute text-accent">
                <defs><marker id="arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0L6 3L0 6Z" fill="currentColor" /></marker></defs>
                {links.map(({ prerequisite, concept }) => {
                  const a = positions.get(prerequisite)!, b = positions.get(concept)!;
                  const x = a.x + width, y = a.y + height / 2, end = b.y + height / 2;
                  const active = focus === prerequisite || focus === concept;
                  const path = b.x - x > gap
                    ? `M${x} ${y} H${x + 18} V${h - 8} H${b.x - 18} V${end} H${b.x - 3}`
                    : `M${x} ${y} C${x + 36} ${y} ${b.x - 36} ${end} ${b.x - 3} ${end}`;
                  return <path key={prerequisite + concept} d={path}
                    stroke="currentColor" fill="none" strokeWidth={active ? 3 : 2} opacity={focus && !active ? 0.25 : 1} markerEnd="url(#arrow)" />;
                })}
              </svg>
              {[...positions].map(([id, { x, y }]) => <div key={id} className="absolute" style={{ left: x, top: y, width, height }}>{node(byId.get(id)!)}</div>)}
            </div>
          </div>
        ) : <ul className="divide-y divide-border">{matches.map(c => <li key={c.id}>{node(c)}</li>)}</ul>}
      </>}
    </div>
  );
}
