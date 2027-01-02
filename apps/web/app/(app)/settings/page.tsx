"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ReminderSettings } from "@/components/reminder";
import { ProfileForm } from "@/components/profile-form";
import { Button, Dialog, ErrorNotice, Field, Margin, Skeleton } from "@/components/ui";
import { api, ApiError, errorMessage, sessionFetch, unwrap } from "@/lib/api";
import { forgetStudent } from "@/lib/offline";
import { dateTime } from "@/lib/format";
import { extensionsQuery, meQuery } from "@/lib/queries";
import { useTitle } from "@/lib/use-title";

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

function DeleteAccount({ id, email }: { id: string; email: string }) {
  const [open, setOpen] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [cleanupFailed, setCleanupFailed] = useState(false);
  const [clearing, setClearing] = useState(false);
  const clearAndLeave = async () => {
    setClearing(true);
    try {
      await forgetStudent(id);
      window.location.assign("/signin");
    } catch {
      setCleanupFailed(true);
      setClearing(false);
    }
  };
  const remove = useMutation({
    mutationFn: (typed: string) => unwrap(api.DELETE("/api/v1/me", { body: { email: typed } })),
    // A full page load also drops every document and answer held in memory.
    onSuccess: async () => {
      setDeleted(true);
      await clearAndLeave();
    },
  });
  const close = () => {
    if (deleted) return;
    remove.reset();
    setCleanupFailed(false);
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
        title={deleted ? "Your account was deleted" : "Delete your account?"}
        description={
          deleted
            ? "Everything on the server has been removed."
            : "This permanently deletes your subjects, documents, questions, highlights, flashcards, quizzes and review history. It cannot be undone. Download your data first if you want to keep it."
        }
      >
        {deleted ? (
          <div className="space-y-4">
            {cleanupFailed && (
              <ErrorNotice>
                Saved data on this device could not be cleared. Try again, or clear this site&rsquo;s data in your browser before closing this page.
              </ErrorNotice>
            )}
            <div className="flex justify-end gap-2">
              <Button onClick={() => window.location.assign("/signin")}>Go to sign in</Button>
              <Button variant="primary" busy={clearing} onClick={() => void clearAndLeave()}>
                Try clearing again
              </Button>
            </div>
          </div>
        ) : (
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
              <Button type="submit" variant="danger" busy={remove.isPending}>
                Delete everything
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </>
  );
}

function Extensions() {
  const { data, error, refetch } = useQuery(extensionsQuery);
  const remove = useMutation({
    mutationFn: (id: string) =>
      unwrap(api.DELETE("/api/v1/me/extensions/{connection_id}", { params: { path: { connection_id: id } } })),
  });
  if (error) return <ErrorNotice onRetry={() => void refetch()}>{error.message}</ErrorNotice>;
  if (!data) return <Skeleton label="Loading connected browsers" rows={1} />;
  return (
    <>
      {!data.length && <p className="mt-1 text-sm text-muted">No browser is connected.</p>}
      <ul className="divide-y divide-border">
        {data.map((x) => (
          <li key={x.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
            <span className="text-sm">
              Connected {dateTime(x.created_at)}
              {x.last_used_at && <span className="text-muted"> · used {dateTime(x.last_used_at)}</span>}
            </span>
            <Button busy={remove.isPending && remove.variables === x.id} onClick={() => remove.mutate(x.id)}>
              Disconnect<span className="sr-only"> the browser connected {dateTime(x.created_at)}</span>
            </Button>
          </li>
        ))}
      </ul>
      {remove.error && <ErrorNotice>{remove.error.message}</ErrorNotice>}
    </>
  );
}

export default function Settings() {
  useTitle("Settings");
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
      <Margin note="Reminder">
        <h2 className="font-semibold">Study reminder</h2>
        <p className="mt-1 mb-4 max-w-prose text-sm text-muted">
          Once a day on this device, while MarginOwl is open in a tab or as an app. It cannot reach you when everything is closed.
        </p>
        <ReminderSettings />
      </Margin>
      <Margin note="Extension">
        <h2 className="font-semibold">Connected browsers</h2>
        <p className="mt-1 max-w-prose text-sm text-muted">
          Connected extensions can search your documents for short quotes, explain selected text, save passages or flashcards and send PDFs to your library. Signing out here does not disconnect them.
        </p>
        <Extensions />
      </Margin>
      <Margin note="Your data">
        <h2 className="font-semibold">Download your data</h2>
        <p className="mt-1 mb-4 max-w-prose text-sm text-muted">
          One JSON file with your subjects, flashcards, review history, highlights, bookmarks and conversations. The
          documents you uploaded are listed but not included, and neither are the pictures of flashcards.
        </p>
        {download.error && <ErrorNotice>{download.error.message}</ErrorNotice>}
        <Button busy={download.isPending} onClick={() => download.mutate()}>
          Download my data
        </Button>
        <h2 className="mt-8 font-semibold">Delete your account</h2>
        <p className="mt-1 mb-4 max-w-prose text-sm text-muted">Removes everything MarginOwl holds about you.</p>
        <DeleteAccount id={me.id} email={me.email} />
      </Margin>
    </div>
  );
}
