import { useEffect, useState } from "react";
import { browser } from "wxt/browser";
import { Button, Field } from "@web/components/ui";
import { ApiError, type Subject } from "@web/lib/api";
import { SERVER } from "../../lib/account";

export type Account = { token: string; email: string; ai: "none" | "demo" | "live"; subjects: Subject[] };
export const linkClass = "inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4";
export const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");
export const isEnded = (e: unknown) => e instanceof ApiError && e.status === 401;

/** The subject used last. Null until it is known, because a select keeps the value it starts with. */
export function useLastSubject() {
  const [last, setLast] = useState<string | null>(null);
  useEffect(() => {
    void browser.storage.local.get("subject").then(({ subject }) => setLast((subject as string | undefined) ?? ""));
  }, []);
  return last;
}

export const SubjectField = ({ subjects, last }: { subjects: Subject[]; last: string }) => (
  <Field label="Subject">
    <select name="subject" defaultValue={subjects.some((s) => s.id === last) ? last : undefined} className="control">
      {subjects.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </select>
  </Field>
);

export function NoSubjects({ onRefresh }: { onRefresh: () => Promise<void> }) {
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    const onFocus = () => void onRefresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [onRefresh]);
  return (
    <div className="space-y-3 rounded-md bg-sunken p-3 text-sm">
      <p>
        Create a subject first.{" "}
        <a href={`${SERVER}/library`} target="_blank" rel="noreferrer" className="text-primary underline underline-offset-4">
          Open your library
        </a>
      </p>
      <Button
        busy={refreshing}
        onClick={() => {
          setRefreshing(true);
          void onRefresh().finally(() => setRefreshing(false));
        }}
      >
        Refresh subjects
      </Button>
    </div>
  );
}
