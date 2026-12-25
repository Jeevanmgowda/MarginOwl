"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "@/lib/api";
import { attemptQuery, configQuery } from "@/lib/queries";
import { Button, ErrorNotice, Field } from "./ui";

/** The student says why they chose a wrong option. AI proposes the idea behind it, and only the student confirms it. */
export function Reason({ attemptId, questionId, hasIdea }: { attemptId: string; questionId: string; hasIdea: boolean }) {
  const queryClient = useQueryClient();
  const { data: config } = useQuery(configQuery);
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState("");
  const path = { params: { path: { attempt_id: attemptId, question_id: questionId } } };
  const read = useMutation({
    meta: { quiet: true },
    mutationFn: (text: string) => unwrap(api.POST("/api/v1/attempts/{attempt_id}/questions/{question_id}/reason", { ...path, body: { text } })),
  });
  const confirm = useMutation({
    mutationFn: (belief: string) =>
      unwrap(api.PUT("/api/v1/attempts/{attempt_id}/questions/{question_id}/reason", { ...path, body: { belief } })),
    onSuccess: (attempt, belief) => {
      queryClient.setQueryData(attemptQuery(attempt.id).queryKey, attempt);
      setSaved(belief ? "Saved. You can check this idea with new questions." : "Saved as a slip.");
      setOpen(false);
      read.reset();
    },
  });
  const error = read.error ?? confirm.error;

  return (
    <div className="mt-3">
      <p role="status" className="text-sm font-medium">
        {saved}
      </p>
      {!open && !saved && (
        <div className="flex flex-wrap gap-2">
          {config && config.ai !== "none" && (
            <Button disabled={confirm.isPending} onClick={() => setOpen(true)}>
              {hasIdea ? "I was thinking something else" : "Say what I was thinking"}
            </Button>
          )}
          {hasIdea && (
            <Button variant="ghost" busy={confirm.isPending} onClick={() => confirm.mutate("")}>
              It was a slip
            </Button>
          )}
        </div>
      )}
      {open && !read.data && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            read.mutate(String(new FormData(e.currentTarget).get("text")));
          }}
        >
          <Field label="Why did you choose this answer?" hint="In your own words. AI reads it to find the idea behind it, which uses one of your AI answers.">
            <textarea name="text" required rows={3} maxLength={1000} autoFocus className="control" />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" busy={read.isPending}>
              Find the idea
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {open && read.data && (
        <div className="rounded-md bg-sunken p-3">
          <p className="text-sm text-muted">{read.data.slip ? "This sounds like a slip, and not like a wrong idea." : "This sounds like you think:"}</p>
          {read.data.belief && <p className="mt-1 break-words">{read.data.belief}</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button busy={confirm.isPending} onClick={() => confirm.mutate(read.data.belief)}>
              Yes, that is it
            </Button>
            <Button variant="ghost" disabled={confirm.isPending} onClick={() => read.reset()}>
              No, say it again
            </Button>
          </div>
        </div>
      )}
      {error && (
        <div className="mt-3">
          <ErrorNotice>{error.message}</ErrorNotice>
        </div>
      )}
    </div>
  );
}
