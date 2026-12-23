"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ProfileForm } from "@/components/profile-form";
import { Button, Dialog, ErrorNotice, Field, Margin, Skeleton } from "@/components/ui";
import { api, ApiError, errorMessage, sessionFetch, unwrap } from "@/lib/api";
import { meQuery } from "@/lib/queries";

async function downloadExport() {
  const response = await sessionFetch(new Request(new URL("/api/v1/me/export", window.location.origin)));
  if (!response.ok) throw new ApiError(errorMessage(null, response.status), response.status);
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = "marginowl-export.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function DeleteAccount({ email }: { email: string }) {
  const [open, setOpen] = useState(false);
  const remove = useMutation({
    mutationFn: (typed: string) => unwrap(api.DELETE("/api/v1/me", { body: { email: typed } })),
    // A full page load also drops every document and answer held in memory.
    onSuccess: () => window.location.assign("/signin"),
  });
  const close = () => {
    remove.reset();
    setOpen(false);
  };
  return (
    <>
      <Button variant="danger" onClick={() => setOpen(true)}>
        Delete my account
      </Button>
      <Dialog
        open={open}
        onClose={close}
        title="Delete your account?"
        description="This permanently deletes your subjects, documents, questions, highlights, flashcards, quizzes and review history. It cannot be undone. Download your data first if you want to keep it."
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            remove.mutate(String(new FormData(e.currentTarget).get("email")));
          }}
        >
          <Field label={`Type ${email} to confirm`}>
            <input name="email" type="email" required autoComplete="off" className="control" />
          </Field>
          {remove.error && <ErrorNotice>{remove.error.message}</ErrorNotice>}
          <div className="flex justify-end gap-2">
            <Button onClick={close}>Keep my account</Button>
            <Button type="submit" variant="danger" busy={remove.isPending || remove.isSuccess}>
              Delete everything
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

export default function Settings() {
  const { data: me, error, refetch } = useQuery(meQuery);
  const download = useMutation({ mutationFn: downloadExport });
  if (error) return <ErrorNotice onRetry={() => void refetch()}>{error.message}</ErrorNotice>;
  if (!me) return <Skeleton label="Loading settings" />;
  return (
    <div className="space-y-10">
      <h1 className="font-serif text-3xl font-semibold">Settings</h1>
      <Margin note="You">
        <h2 className="mb-4 font-semibold">Your preferences</h2>
        <div className="max-w-lg">
          <ProfileForm me={me} action="Save changes" />
        </div>
      </Margin>
      <Margin note="Your data">
        <h2 className="font-semibold">Download your data</h2>
        <p className="mt-1 mb-4 max-w-prose text-sm text-muted">
          One JSON file with your subjects, flashcards, review history, highlights, bookmarks and conversations. The PDFs you
          uploaded are listed but not included.
        </p>
        {download.error && <ErrorNotice>{download.error.message}</ErrorNotice>}
        <Button busy={download.isPending} onClick={() => download.mutate()}>
          Download my data
        </Button>
        <h2 className="mt-8 font-semibold">Delete your account</h2>
        <p className="mt-1 mb-4 max-w-prose text-sm text-muted">Removes everything MarginOwl holds about you.</p>
        <DeleteAccount email={me.email} />
      </Margin>
    </div>
  );
}
