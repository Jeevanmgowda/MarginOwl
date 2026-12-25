"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { api, unwrap, type Concept } from "@/lib/api";
import { percent } from "@/lib/format";
import { masteryQuery } from "@/lib/queries";
import { Button, Dialog, ErrorNotice, Field } from "./ui";

const linkClass = "inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4";

export type OthersState = {
  concepts: Concept[];
  isPending: boolean;
  error: Error | null;
  refetch: () => void;
};

/** Rename a concept, or join it with another one that means the same. */
export function ConceptNames({ concept, others }: { concept: Concept; others: OthersState }) {
  const [open, setOpen] = useState<"rename" | "join" | null>(null);
  const path = { params: { path: { concept_id: concept.id } } };
  const rename = useMutation({
    mutationFn: (name: string) => unwrap(api.PUT("/api/v1/learning/concepts/{concept_id}", { ...path, body: { name } })),
    onSuccess: () => setOpen(null),
  });
  const join = useMutation({
    // This page is about a concept that no longer exists, so it must not be loaded again before leaving.
    meta: { quiet: true },
    mutationFn: (into: string) => unwrap(api.POST("/api/v1/learning/concepts/{concept_id}/join", { ...path, body: { into } })),
    // A full page load, because names and numbers change in every list.
    onSuccess: (_, into) => window.location.assign(`/progress/concepts/${into}`),
  });
  const close = () => {
    rename.reset();
    join.reset();
    setOpen(null);
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-x-5">
        <button type="button" onClick={() => setOpen("rename")} className={linkClass}>
          Rename
        </button>
        {!!others.concepts.length && (
          <button type="button" onClick={() => setOpen("join")} className={linkClass}>
            Join with another concept
          </button>
        )}
      </div>
      {others.error && <ErrorNotice onRetry={others.refetch}>{others.error.message}</ErrorNotice>}
      <Dialog open={open === "rename"} onClose={close} title="Rename this concept">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            rename.mutate(String(new FormData(e.currentTarget).get("name")));
          }}
        >
          <Field label="Name">
            <input name="name" required maxLength={120} pattern=".*\S.*" defaultValue={concept.name} className="control" />
          </Field>
          {rename.error && <ErrorNotice>{rename.error.message}</ErrorNotice>}
          <div className="flex justify-end">
            <Button type="submit" variant="primary" busy={rename.isPending}>
              Save name
            </Button>
          </div>
        </form>
      </Dialog>
      <Dialog
        open={open === "join"}
        onClose={close}
        title={`Join “${concept.name}”`}
        description="Its answers and mix-ups move to the concept you choose, and its name is not used any more. This cannot be undone."
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            join.mutate(String(new FormData(e.currentTarget).get("into")));
          }}
        >
          <Field label="Join with">
            <select name="into" required className="control">
              {others.concepts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
          {join.error && <ErrorNotice>{join.error.message}</ErrorNotice>}
          <div className="flex justify-end gap-2">
            <Button onClick={close}>Keep both</Button>
            <Button type="submit" variant="danger" busy={join.isPending || join.isSuccess}>
              Join them
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

/** The concepts a student wants to understand before this one. Their study plan puts weak ones first. */
export function ConceptNeeds({ concept, needs, neededBy, others }: { concept: Concept; needs: string[]; neededBy: string[]; others: OthersState }) {
  const change = useMutation({
    mutationFn: (ids: string[]) =>
      unwrap(api.PUT("/api/v1/learning/concepts/{concept_id}/needs", { params: { path: { concept_id: concept.id } }, body: { needs: ids } })),
  });
  // One whose quizzes were deleted has nothing to show, but stays linked in case it comes back.
  const shown = others.concepts.filter((c) => needs.includes(c.id));
  const later = others.concepts.filter((c) => neededBy.includes(c.id));
  const free = others.concepts.filter((c) => !needs.includes(c.id) && !neededBy.includes(c.id));
  const name = (c: Concept) => (
    <Link href={`/progress/concepts/${c.id}`} className="inline-block py-1 break-words underline-offset-4 hover:underline">
      {c.name}
    </Link>
  );
  return (
    <>
      <h2 className="font-semibold">What you need first</h2>
      <p className="mt-1 max-w-prose text-sm text-muted">
        Add concepts this one builds on. Your study plan puts them first while you are not sure of them.
      </p>
      {!!shown.length && (
        <ul className="mt-1 divide-y divide-border">
          {shown.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-4 py-1">
              <span className="min-w-0">
                {name(c)}{" "}
                <span className="text-sm text-muted tabular-nums">
                  {c.estimate === null ? "not enough answers yet" : percent(c.estimate)}
                </span>
              </span>
              <button type="button" disabled={change.isPending} onClick={() => change.mutate(needs.filter((id) => id !== c.id))} className={linkClass}>
                Remove<span className="sr-only"> {c.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!!free.length && (
        <form
          className="mt-3 flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            change.mutate([...needs, String(new FormData(e.currentTarget).get("add"))]);
          }}
        >
          <Field label="Add a concept">
            <select name="add" className="control sm:w-64">
              {free.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
          <Button type="submit" busy={change.isPending}>
            Add
          </Button>
        </form>
      )}
      {others.isPending && (
        <p role="status" className="mt-2 text-sm text-muted">
          Loading concepts...
        </p>
      )}
      {others.error && (
        <div className="mt-3">
          <ErrorNotice onRetry={others.refetch}>{others.error.message}</ErrorNotice>
        </div>
      )}
      {!others.isPending && !others.error && !others.concepts.length && (
        <p className="mt-1 text-sm">There is no other concept in this subject yet.</p>
      )}
      {change.error && (
        <div className="mt-3">
          <ErrorNotice>{change.error.message}</ErrorNotice>
        </div>
      )}
      {!!later.length && (
        <p className="mt-3 text-sm text-muted">
          Needed for{" "}
          {later.map((c, i) => (
            <span key={c.id}>
              {i > 0 && ", "}
              {name(c)}
            </span>
          ))}
          .
        </p>
      )}
    </>
  );
}

/** The other concepts of the same subject. */
export function useOthers(concept?: Concept): OthersState {
  const query = useQuery(masteryQuery);
  const concepts = query.data?.concepts.filter((c) => c.subject_id === concept?.subject_id && c.id !== concept?.id) ?? [];
  return {
    concepts,
    isPending: !query.data && query.isPending,
    error: !query.data ? query.error : null,
    refetch: () => void query.refetch(),
  };
}
