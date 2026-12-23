"use client";

import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { SubjectDialog } from "@/components/subject-dialog";
import { Button, ErrorNotice, Skeleton } from "@/components/ui";
import { daysUntil, inDays, plural } from "@/lib/format";
import { subjectsQuery } from "@/lib/queries";

export default function Library() {
  const router = useRouter();
  const { data, error, refetch } = useQuery(subjectsQuery);
  const [creating, setCreating] = useState(false);
  return (
    <>
      <div className="mb-6 flex items-center justify-between gap-4">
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
      <ul className="divide-y divide-border border-y border-border empty:border-0">
        {data?.map((s) => (
          <li key={s.id}>
            <Link href={`/library/${s.id}`} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-4 hover:text-primary">
              <span className="min-w-0 text-lg font-medium break-words">{s.name}</span>
              <span className="text-sm text-muted">
                {plural(s.resource_count, "document")}, {plural(s.card_count, "flashcard")}
                {s.due_count > 0 && `, ${s.due_count} due`}
                {s.exam_date && daysUntil(s.exam_date) >= 0 && `. Exam: ${inDays(daysUntil(s.exam_date)).toLowerCase()}`}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <SubjectDialog open={creating} onClose={() => setCreating(false)} onSaved={(s) => router.push(`/library/${s.id}`)} />
    </>
  );
}
