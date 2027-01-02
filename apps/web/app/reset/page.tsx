"use client";

import { useMutation } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { Button, ErrorNotice, Field, LinkButton, Owl, Skeleton } from "@/components/ui";
import { api, unwrap } from "@/lib/api";
import { useTitle } from "@/lib/use-title";

function Reset() {
  const params = useSearchParams();
  const [token] = useState(params.get("token_hash"));
  const verified = useRef(false);

  // Keeps the link out of the browser history. It is only used on submit, because mail scanners open links too.
  useEffect(() => window.history.replaceState(null, "", "/reset"), []);

  const save = useMutation({
    mutationFn: async (password: string) => {
      if (!verified.current) await unwrap(api.POST("/api/v1/auth/recover/verify", { body: { token_hash: token! } }));
      verified.current = true; // the link works once, so a refused password must not send it again
      await unwrap(api.PUT("/api/v1/auth/password", { body: { password } }));
    },
  });

  if (save.isSuccess) {
    return (
      <>
        <p role="status">Your password has been changed.</p>
        <LinkButton href="/signin" variant="primary">
          Sign in
        </LinkButton>
      </>
    );
  }
  if (!token) {
    return (
      <>
        <p>Open this page from the link in your password reset email.</p>
        <LinkButton href="/signin">Back to sign in</LinkButton>
      </>
    );
  }
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(String(new FormData(e.currentTarget).get("password")));
      }}
    >
      <Field label="New password" hint="At least 8 characters.">
        <input name="password" type="password" required minLength={8} maxLength={200} autoComplete="new-password" className="control" />
      </Field>
      {save.error && <ErrorNotice>{save.error.message}</ErrorNotice>}
      <Button type="submit" variant="primary" busy={save.isPending} className="w-full">
        Change password
      </Button>
      {save.error && (
        <LinkButton href="/signin" variant="ghost" className="w-full">
          Back to sign in
        </LinkButton>
      )}
    </form>
  );
}

export default function ResetPage() {
  useTitle("Choose a new password");
  return (
    <main className="mx-auto max-w-md space-y-5 px-5 py-14">
      <p className="flex items-center gap-2 font-semibold">
        <Owl /> MarginOwl
      </p>
      <h1 className="font-serif text-3xl font-semibold">Choose a new password</h1>
      <Suspense fallback={<Skeleton rows={1} />}>
        <Reset />
      </Suspense>
    </main>
  );
}
