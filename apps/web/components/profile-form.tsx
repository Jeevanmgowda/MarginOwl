"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, unwrap, type Me, type Profile } from "@/lib/api";
import { LANGUAGES, MODES } from "@/lib/choices";
import { percent } from "@/lib/format";
import { meQuery } from "@/lib/queries";
import { Button, ErrorNotice, Field } from "./ui";

/** Saves the profile. The first save also finishes onboarding. */
export function useSaveProfile(onSaved?: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: Profile) => unwrap(api.PUT("/api/v1/me", { body })),
    onSuccess: (me) => {
      queryClient.setQueryData(meQuery.queryKey, me);
      onSaved?.();
    },
  });
}

const TIMES = { "": "No preference", morning: "Morning", afternoon: "Afternoon", evening: "Evening", night: "Night" } as const;

const Options = ({ of }: { of: Record<string, string> }) =>
  Object.entries(of).map(([value, label]) => (
    <option key={value} value={value}>
      {label}
    </option>
  ));

export function ProfileForm({ me, action, onSaved }: { me: Me; action: string; onSaved?: () => void }) {
  const save = useSaveProfile(onSaved);
  return (
    <form
      className="space-y-4"
      onChange={() => save.isSuccess && save.reset()}
      onSubmit={(e) => {
        e.preventDefault();
        const form = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
        save.mutate({ ...form, daily_minutes: Number(form.daily_minutes) || null, recall_target: Number(form.recall_target) } as Profile);
      }}
    >
      <Field label="Name (optional)">
        <input name="display_name" autoComplete="given-name" maxLength={120} defaultValue={me.display_name} className="control" />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Answer language">
          <select name="language" defaultValue={me.language} className="control">
            <Options of={LANGUAGES} />
          </select>
        </Field>
        <Field label="Explanation style">
          <select name="explanation_style" defaultValue={me.explanation_style} className="control">
            <Options of={MODES} />
          </select>
        </Field>
      </div>
      <p className="text-sm text-muted">Owl starts with these. You can change them for any question.</p>
      <details className="rounded-md border border-border">
        <summary className="flex min-h-11 items-center px-3 text-sm font-medium">Study details (optional)</summary>
        <div className="grid gap-4 p-3 pt-1 sm:grid-cols-2">
          <p className="text-sm text-muted sm:col-span-2">
            Your study plan uses the minutes, and reviews use the share to remember. The rest is only kept for later.
          </p>
          <Field label="University">
            <input name="university" maxLength={120} defaultValue={me.university} className="control" />
          </Field>
          <Field label="Degree or specialization">
            <input name="degree" maxLength={120} defaultValue={me.degree} className="control" />
          </Field>
          <Field label="Year and semester">
            <input name="study_year" maxLength={120} defaultValue={me.study_year} className="control" />
          </Field>
          <Field label="Minutes a day for study">
            <input
              name="daily_minutes"
              type="number"
              inputMode="numeric"
              min={5}
              max={1440}
              defaultValue={me.daily_minutes ?? ""}
              className="control"
            />
          </Field>
          <Field label="Flashcards to remember" hint="A higher share means more reviews. It applies from the next review of each card.">
            <select name="recall_target" defaultValue={me.recall_target} className="control">
              {[...new Set([0.8, 0.85, 0.9, 0.95, me.recall_target])].sort().map((share) => (
                <option key={share} value={share}>
                  {percent(share)} when they come back
                </option>
              ))}
            </select>
          </Field>
          <Field label="Best time to study">
            <select name="study_time" defaultValue={me.study_time} className="control">
              <Options of={TIMES} />
            </select>
          </Field>
        </div>
      </details>
      {save.error && <ErrorNotice>{save.error.message}</ErrorNotice>}
      <div className="flex items-center gap-3">
        <Button type="submit" variant="primary" busy={save.isPending}>
          {action}
        </Button>
        <p role="status" className="text-sm text-muted">
          {save.isSuccess && "Saved."}
        </p>
      </div>
    </form>
  );
}
