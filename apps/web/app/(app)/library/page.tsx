"use client";

import { useQuery } from "@tanstack/react-query";
import { ChevronRight, FolderOpen, Plus, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { SubjectDialog } from "@/components/subject-dialog";
import { Button, ErrorNotice, Skeleton } from "@/components/ui";
import { daysUntil, inDays, plural } from "@/lib/format";
import { subjectsQuery } from "@/lib/queries";
import { useTitle } from "@/lib/use-title";

export default function Library() {
  useTitle("Library");
  const router = useRouter();
  const { data, error, refetch } = useQuery(subjectsQuery);
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const matches = data?.filter((subject) => subject.name.toLowerCase().includes(term));
  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <h1 className="font-serif text-3xl font-semibold">Library</h1>
        <Button variant="primary" onClick={() => setCreating(true)}>
          <Plus aria-hidden className="size-4" /> New subject
        </Button>
      </div>
      {error && <ErrorNotice onRetry={() => void refetch()}>{error.message}</ErrorNotice>}
      {!data && !error && <Skeleton label="Loading subjects" />}
      {data?.length === 0 && (
        <p className="text-muted">No subjects yet. Create one for each course, then upload its notes.</p>
      )}
      {!!data?.length && (data.length > 1 || query) && (
        <div className="mb-5">
          <label className="relative block">
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
            <input type="search" className="control pl-10!" aria-label="Filter subjects" placeholder="Filter subjects by name"
              value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
          <p role="status" className="mt-2 text-sm text-muted empty:hidden">
            {term && (matches?.length ? plural(matches.length, "subject") : "No matching subjects. Try a shorter name.")}
          </p>
        </div>
      )}
      <ul className="divide-y divide-border border-y border-border empty:border-0">
        {matches?.map((s) => (
          <li key={s.id}>
            <Link href={`/library/${s.id}`} className="group flex items-center gap-3 rounded-md py-4 hover:bg-sunken sm:px-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-md bg-primary-soft text-primary">
                <FolderOpen aria-hidden className="size-5" />
              </span>
              <div className="min-w-0 flex-1">
              <span className="block text-lg font-medium wrap-anywhere group-hover:text-primary">{s.name}</span>
              <span className="text-sm text-muted">
                {plural(s.resource_count, "document")}, {plural(s.card_count, "flashcard")}
                {s.due_count > 0 && `, ${s.due_count} due`}
                {s.exam_date && daysUntil(s.exam_date) >= 0 && `. Exam: ${inDays(daysUntil(s.exam_date)).toLowerCase()}`}
              </span>
              </div>
              <ChevronRight aria-hidden className="size-4 shrink-0 text-muted group-hover:text-primary" />
            </Link>
          </li>
        ))}
      </ul>
      <SubjectDialog open={creating} onClose={() => setCreating(false)} onSaved={(s) => router.push(`/library/${s.id}`)} />
    </>
  );
}
