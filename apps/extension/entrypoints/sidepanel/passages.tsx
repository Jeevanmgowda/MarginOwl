import { useState } from "react";
import { browser } from "wxt/browser";
import { Button, ErrorNotice } from "@web/components/ui";
import { unwrap } from "@web/lib/api";
import { client, SERVER } from "../../lib/account";
import type { Selection } from "../../lib/selection";
import { type Account, isEnded, linkClass, message, NoSubjects, SubjectField, useLastSubject } from "./shared";

type Props = { account: Account; selection: Selection; onEnded: (token: string, e: unknown) => void };
type Found = Awaited<ReturnType<typeof search>>;

const search = (token: string, text: string) => unwrap(client(token).POST("/api/v1/extension/search", { body: { text, title: "" } }));

/** Where the student's own documents speak about the selected text. */
export function SearchDocuments({ account, selection, onEnded }: Props) {
  const [found, setFound] = useState<Found | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const start = async () => {
    setBusy(true);
    setError("");
    try {
      setFound(await search(account.token, selection.text));
    } catch (e) {
      if (isEnded(e)) return onEnded(account.token, e);
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="Your documents" className="space-y-3">
      {!found && (
        <Button busy={busy} onClick={() => void start()}>
          Find in my documents
        </Button>
      )}
      {error && <ErrorNotice>{error}</ErrorNotice>}
      <p role="status" className="text-sm font-medium">
        {found &&
          (!found.documents
            ? "You have no documents to search yet."
            : !found.passages.length
              ? "Your documents do not cover this."
              : found.status === "strong"
                ? "In your documents"
                : "Your documents only partly match this")}
      </p>
      {!!found?.passages.length && (
        <ul className="space-y-4">
          {found.passages.map((p) => (
            <li key={`${p.resource_id} ${p.page_number} ${p.quote}`} className="border-l-2 border-rule pl-3">
              <p className="font-serif break-words">{p.quote}</p>
              <a
                href={`${SERVER}/read/${p.resource_id}?page=${p.page_number}`}
                target="_blank"
                rel="noreferrer"
                className={`${linkClass} max-w-full break-words`}
              >
                {p.resource_title}, page {p.page_number}
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Keeps the selected text in a subject, without making a card. */
export function PassageForm({ account, selection, onEnded, onRefreshSubjects }: Props & { onRefreshSubjects: () => Promise<void> }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [savedIn, setSavedIn] = useState("");
  const last = useLastSubject();
  if (!account.subjects.length) return <NoSubjects onRefresh={onRefreshSubjects} />;
  if (last === null) return null;

  const save = async (subject_id: string) => {
    setSaving(true);
    setError("");
    try {
      const body = { subject_id, text: selection.text, source_url: selection.url, source_title: selection.title };
      await unwrap(client(account.token).POST("/api/v1/passages", { body }));
      setSavedIn(subject_id);
      void browser.storage.local.set({ subject: subject_id });
    } catch (e) {
      if (isEnded(e)) return onEnded(account.token, e);
      setError(message(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-labelledby="passage" className="border-t border-border pt-4">
      <h2 id="passage" className="mb-3 font-semibold">
        Save this passage
      </h2>
      {!savedIn && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save(String(new FormData(e.currentTarget).get("subject")));
          }}
        >
          <SubjectField subjects={account.subjects} last={last} />
          {error && <ErrorNotice>{error}</ErrorNotice>}
          <Button type="submit" variant="primary" busy={saving}>
            Save passage
          </Button>
        </form>
      )}
      <p role="status" className="text-sm font-medium">
        {savedIn && "Passage saved."}
      </p>
      {savedIn && (
        <a href={`${SERVER}/library/${savedIn}`} target="_blank" rel="noreferrer" className={linkClass}>
          Open it in your library
        </a>
      )}
    </section>
  );
}
