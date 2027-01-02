"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button, ErrorNotice, Owl, Skeleton } from "@/components/ui";
import { api, unwrap } from "@/lib/api";
import { CONNECT_KEY } from "@/lib/connect";
import { meQuery } from "@/lib/queries";
import { useTitle } from "@/lib/use-title";

/** Opened by the browser extension. Nothing is shared until the student agrees here. */
export default function ConnectExtension() {
  useTitle("Connect the browser extension");
  const [request, setRequest] = useState<{ extension: string; challenge: string; state: string } | null>();
  const [handoffFailed, setHandoffFailed] = useState(false);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const [extension, challenge, state] = ["extension_id", "challenge", "state"].map((name) => query.get(name) ?? "") as [string, string, string];
    const valid = /^[a-p]{32}$/.test(extension) && !!challenge && !!state;
    // Signing in first loads another page, which finds its way back with this.
    let saved = true;
    if (valid) {
      try {
        sessionStorage.setItem(CONNECT_KEY, window.location.search);
      } catch {
        saved = false;
      }
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the address is only known in the browser
    setHandoffFailed(!saved);
    setRequest(valid ? { extension, challenge, state } : null);
  }, []);
  const me = useQuery({ ...meQuery, enabled: !!request });

  const leave = (address: string, result: Record<string, string>) => {
    try {
      sessionStorage.removeItem(CONNECT_KEY);
    } catch {
      // Storage may be blocked; still finish the redirect.
    }
    window.location.assign(`${address}?${new URLSearchParams({ ...result, state: request!.state })}`);
  };
  const allow = useMutation({
    mutationFn: () =>
      unwrap(
        api.POST("/api/v1/me/extensions", {
          body: { extension_id: request!.extension, challenge: request!.challenge, expected_user_id: me.data!.id },
        }),
      ),
    onSuccess: ({ redirect, code }) => leave(redirect, { code }),
  });

  return (
    <main className="mx-auto max-w-lg px-5 py-10">
      <p className="mb-6 flex items-center gap-2 font-semibold">
        <Owl /> MarginOwl
      </p>
      {handoffFailed && (
        <div className="mb-4">
          <ErrorNotice>
            Browser storage is blocked, so signing in cannot return here automatically. If you are asked to sign in, sign
            in first and click Connect in the extension again.
          </ErrorNotice>
        </div>
      )}
      {request === null && <ErrorNotice>This page is opened by the MarginOwl browser extension. Start from there.</ErrorNotice>}
      {request !== null && !me.data && !me.error && <Skeleton label="Loading" rows={2} />}
      {me.error && <ErrorNotice onRetry={() => void me.refetch()}>{me.error.message}</ErrorNotice>}
      {request && me.data && (
        <div className="border-l-2 border-rule pl-5">
          <h1 className="font-serif text-2xl font-semibold">Connect the browser extension?</h1>
          <p className="mt-2 break-words text-muted">You are signed in as {me.data.email}.</p>
          <p className="mt-4">It will be able to:</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li>see your email address and your subjects, with their exam dates and card counts</li>
            <li>save selected text with its web address as a passage or flashcard, and add PDFs you send</li>
            <li>search your documents for a selection and read up to five short quotes per search, with titles and page numbers</li>
            <li>explain text you select, which counts towards your AI answers for the day</li>
          </ul>
          <p className="mt-4 text-sm text-muted">
            It cannot download your library PDFs or change your account. You can disconnect it in Settings at any time.
          </p>
          {allow.error && (
            <div className="mt-4">
              <ErrorNotice>{allow.error.message}</ErrorNotice>
            </div>
          )}
          <div className="mt-6 flex flex-wrap gap-2">
            <Button variant="primary" busy={allow.isPending || allow.isSuccess} onClick={() => allow.mutate()}>
              Connect
            </Button>
            <Button onClick={() => leave(`https://${request.extension}.chromiumapp.org/`, { error: "access_denied" })}>Cancel</Button>
          </div>
        </div>
      )}
    </main>
  );
}
