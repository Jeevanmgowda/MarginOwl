"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button, ErrorNotice, Field, Owl, Skeleton } from "@/components/ui";
import { api, unwrap } from "@/lib/api";
import { configQuery } from "@/lib/queries";

export default function SignIn() {
  const config = useQuery(configQuery);
  const [creating, setCreating] = useState(false);
  const [checkEmail, setCheckEmail] = useState(false);
  const dev = config.data?.auth_mode === "dev";

  const signIn = useMutation({
    mutationFn: async ({ email, password }: { email: string; password: string }) => {
      if (dev) {
        await unwrap(api.POST("/api/v1/auth/dev", { body: { email } }));
      } else if (creating) {
        const result = await unwrap(api.POST("/api/v1/auth/signup", { body: { email, password } }));
        if (!result.signed_in) return setCheckEmail(true);
      } else {
        await unwrap(api.POST("/api/v1/auth/session", { body: { email, password } }));
      }
      window.location.assign("/");
    },
  });

  return (
    <main className="mx-auto grid min-h-dvh max-w-5xl items-center gap-10 px-5 py-10 md:grid-cols-[1.1fr_1fr] md:gap-16">
      <div className="border-l-2 border-rule pl-5 md:pl-8">
        <p className="flex items-center gap-2 font-semibold">
          <Owl /> MarginOwl
        </p>
        <h1 className="mt-5 font-serif text-4xl leading-tight font-semibold md:text-5xl">
          Understand anything. Remember what matters.
        </h1>
        <p className="mt-4 max-w-md text-muted">
          Open your own notes, ask about any topic, check the page it came from, and keep it with flashcards.
        </p>
      </div>
      <div>
        {config.isPending && <Skeleton rows={2} />}
        {config.error && (
          <ErrorNotice onRetry={() => void config.refetch()}>MarginOwl&rsquo;s server is not responding.</ErrorNotice>
        )}
        {checkEmail && (
          <p role="status" className="rounded-md bg-sunken p-4">
            Check your email and open the link to finish creating your account. Then sign in here.
          </p>
        )}
        {config.data && (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              signIn.mutate({ email: String(form.get("email")), password: String(form.get("password") ?? "") });
            }}
          >
            <h2 className="text-xl font-semibold">{creating ? "Create an account" : "Sign in"}</h2>
            {dev && (
              <p className="rounded-md bg-sunken p-3 text-sm">
                Development sign-in. Any email works and there is no password. It is disabled outside development.
              </p>
            )}
            <Field label="Email">
              <input name="email" type="email" required autoComplete="email" className="control" />
            </Field>
            {!dev && (
              <Field label="Password" hint={creating ? "At least 8 characters." : undefined}>
                <input
                  name="password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete={creating ? "new-password" : "current-password"}
                  className="control"
                />
              </Field>
            )}
            {signIn.error && <ErrorNotice>{signIn.error.message}</ErrorNotice>}
            <Button type="submit" variant="primary" busy={signIn.isPending} className="w-full">
              {creating ? "Create account" : "Sign in"}
            </Button>
            {!dev && (
              <Button variant="ghost" className="w-full" onClick={() => setCreating(!creating)}>
                {creating ? "I already have an account" : "Create an account"}
              </Button>
            )}
          </form>
        )}
      </div>
    </main>
  );
}
