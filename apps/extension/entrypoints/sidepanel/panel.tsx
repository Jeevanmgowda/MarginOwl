import { useCallback, useEffect, useRef, useState } from "react";
import { browser } from "wxt/browser";
import { Markdown } from "@web/components/markdown";
import { Button, ErrorNotice, Field, Owl, Skeleton } from "@web/components/ui";
import { ApiError, errorMessage, unwrap, type Subject } from "@web/lib/api";
import { readEvents } from "@web/lib/sse";
import { client, connect, forget, savedToken, SERVER } from "../../lib/account";
import { clearSelectionIntent, clip, selectionKey, type Selection } from "../../lib/selection";

type Account = { token: string; email: string; ai: "none" | "demo" | "live"; subjects: Subject[] };
const linkClass = "inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4";
const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");
const isEnded = (e: unknown) => e instanceof ApiError && e.status === 401;

/** The text that was last sent to the panel of this window. */
function useSelection() {
  const [selection, setSelection] = useState<Selection | null>(null);
  const key = useRef("");
  useEffect(() => {
    const changed = (changes: Record<string, { newValue?: unknown }>) => {
      const next = changes[key.current];
      if (next) setSelection((next.newValue as Selection | undefined) ?? null);
    };
    browser.storage.session.onChanged.addListener(changed);
    void browser.windows.getCurrent().then(async ({ id }) => {
      key.current = selectionKey(id!);
      const saved = await browser.storage.session.get(key.current);
      setSelection((saved[key.current] as Selection | undefined) ?? null);
    });
    return () => browser.storage.session.onChanged.removeListener(changed);
  }, []);
  const intentDone = useCallback(
    (s: Selection) => (key.current ? clearSelectionIntent(key.current, s.id) : Promise.resolve()),
    [],
  );
  return { selection, intentDone };
}

export function Panel() {
  const { selection, intentDone } = useSelection();
  const [account, setAccount] = useState<Account | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const activeToken = useRef<string | undefined>(undefined);
  useEffect(() => {
    activeToken.current = account?.token;
  }, [account?.token]);

  const load = useCallback(async (token: string | undefined) => {
    setError("");
    if (!token) return setAccount(null);
    try {
      const api = client(token);
      const [who, subjects] = await Promise.all([
        unwrap(api.GET("/api/v1/extension/account")),
        unwrap(api.GET("/api/v1/subjects")),
      ]);
      setAccount({ token, ...who, subjects });
    } catch (e) {
      if (!isEnded(e)) return setError(e instanceof ApiError && e.status === 0 ? "MarginOwl cannot be reached." : message(e));
      await forget();
      setAccount(null);
      setError(message(e));
    }
  }, []);

  useEffect(() => {
    void savedToken().then(load);
  }, [load]);

  const ended = useCallback(async (token: string, e: unknown) => {
    if (activeToken.current !== token) return;
    await forget();
    if (activeToken.current !== token) return;
    activeToken.current = undefined;
    setAccount(null);
    setError(message(e));
  }, []);

  const refreshSubjects = useCallback(async () => {
    if (!account) return;
    try {
      const subjects = await unwrap(client(account.token).GET("/api/v1/subjects"));
      setAccount((prev) => (prev?.token === account.token ? { ...prev, subjects } : prev));
    } catch (e) {
      if (isEnded(e)) await ended(account.token, e);
    }
  }, [account, ended]);

  const start = async () => {
    setBusy(true);
    setError("");
    try {
      await load(await connect());
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    const reached = await unwrap(client(account!.token).DELETE("/api/v1/extension/connection")).then(
      () => true,
      isEnded,
    );
    await forget();
    setAccount(null);
    setBusy(false);
    setError(reached ? "" : "Disconnected here, but MarginOwl could not be told. Remove this browser in its settings too.");
  };

  return (
    <main className="min-h-dvh p-4">
      <h1 className="mb-4 flex items-center gap-2 font-semibold">
        <Owl /> MarginOwl
      </h1>
      {account === undefined && !error && <Skeleton label="Loading" rows={2} />}
      {account === undefined && error && (
        <ErrorNotice onRetry={() => void savedToken().then(load)}>{error}</ErrorNotice>
      )}
      {account === null && (
        <div className="space-y-4">
          <p className="text-muted">
            Explain text you select on any page, and save it as a flashcard. Connect your MarginOwl account to start.
          </p>
          {error && <ErrorNotice>{error}</ErrorNotice>}
          <Button variant="primary" busy={busy} onClick={() => void start()}>
            Connect
          </Button>
        </div>
      )}
      {account && (
        <>
          {selection?.text ? (
            <Work key={selection.id} account={account} selection={selection} onIntentDone={intentDone} onEnded={ended} onRefreshSubjects={refreshSubjects} />
          ) : (
            <p className="text-muted">
              Select text on a page, then right-click it and choose “Explain with MarginOwl” or “Make a flashcard in MarginOwl”.
            </p>
          )}
          <footer className="mt-8 border-t border-border pt-2 text-sm text-muted">
            <p className="break-words">Connected as {account.email}</p>
            <button type="button" disabled={busy} onClick={() => void disconnect()} className={linkClass}>
              Disconnect
            </button>
          </footer>
        </>
      )}
    </main>
  );
}

function Work({
  account,
  selection,
  onIntentDone,
  onEnded,
  onRefreshSubjects,
}: {
  account: Account;
  selection: Selection;
  onIntentDone: (s: Selection) => void;
  onEnded: (token: string, e: unknown) => void;
  onRefreshSubjects: () => Promise<void>;
}) {
  const [answer, setAnswer] = useState("");
  const [phase, setPhase] = useState<"idle" | "writing" | "done">("idle");
  const [error, setError] = useState("");
  const [making, setMaking] = useState(selection.intent === "card");
  const stop = useRef<AbortController | null>(null);
  const wanted = useRef(selection.intent);

  const explain = useCallback(async () => {
    stop.current?.abort();
    const controller = new AbortController();
    stop.current = controller;
    setError("");
    setAnswer("");
    setPhase("writing");
    try {
      const response = await fetch(`${SERVER}/api/v1/extension/explain`, {
        method: "POST",
        credentials: "omit",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${account.token}` },
        body: JSON.stringify({ text: selection.text, title: selection.title }),
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        throw new ApiError(errorMessage(await response.json().catch(() => null), response.status), response.status);
      }
      let finished = false;
      for await (const { event, data } of readEvents(response.body)) {
        if (event === "delta") setAnswer((a) => a + (data as string));
        else if (event === "done") finished = true;
        else if (event === "error") throw new ApiError((data as { message: string }).message, 200);
      }
      if (!finished) throw new ApiError("The answer was interrupted. Try again.", 0);
      setPhase("done");
    } catch (e) {
      if (controller.signal.aborted) return;
      if (isEnded(e)) return onEnded(account.token, e);
      setPhase("idle");
      setError(e instanceof ApiError ? e.message : "MarginOwl cannot be reached. Try again.");
    }
  }, [account.token, selection.text, selection.title, onEnded]);

  useEffect(() => {
    const intent = wanted.current;
    if (intent) onIntentDone(selection);
    if (intent === "explain" && account.ai !== "none") {
      // Wait a tick so StrictMode's setup -> cleanup -> setup only sends one request.
      const timer = setTimeout(() => {
        wanted.current = null;
        void explain();
      }, 0);
      return () => clearTimeout(timer);
    }
    wanted.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each selection, which remounts this component
  }, []);
  useEffect(() => {
    const leave = () => stop.current?.abort();
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, []);

  return (
    <div className="space-y-5">
      <section aria-labelledby="selected">
        <h2 id="selected" className="text-sm text-muted">
          Selected text
        </h2>
        <blockquote className="mt-1 max-h-40 overflow-y-auto border-l-2 border-rule pl-3 font-serif break-words whitespace-pre-line" tabIndex={0}>
          {selection.text}
        </blockquote>
        {selection.cut && <p className="mt-1 text-sm">Only the first 4,000 characters are used.</p>}
        {selection.title && <p className="mt-1 text-sm break-words text-muted">{selection.title}</p>}
      </section>

      {account.ai === "none" ? (
        <p className="rounded-md bg-sunken p-3 text-sm">
          AI is not set up on this server, so Owl cannot explain this. You can still make a flashcard.
        </p>
      ) : (
        <section aria-label="Explanation" aria-busy={phase === "writing"} className="space-y-3">
          {answer && <Markdown>{answer}</Markdown>}
          {phase === "done" && (
            <p className="text-sm text-muted">From general knowledge. It was not checked against your documents.</p>
          )}
          {error && <ErrorNotice>{error}</ErrorNotice>}
          {phase !== "done" && (
            <Button variant={making ? "secondary" : "primary"} busy={phase === "writing"} onClick={() => void explain()}>
              {phase === "writing" ? "Explaining" : error ? "Try again" : "Explain"}
            </Button>
          )}
        </section>
      )}

      {making ? (
        <CardForm account={account} selection={selection} onEnded={onEnded} onRefreshSubjects={onRefreshSubjects} />
      ) : (
        <Button onClick={() => setMaking(true)}>Make a flashcard</Button>
      )}
    </div>
  );
}

function CardForm({
  account,
  selection,
  onEnded,
  onRefreshSubjects,
}: {
  account: Account;
  selection: Selection;
  onEnded: (token: string, e: unknown) => void;
  onRefreshSubjects: () => Promise<void>;
}) {
  const [phase, setPhase] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState("");
  const [last, setLast] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    void browser.storage.local.get("subject").then(({ subject }) => setLast((subject as string | undefined) ?? ""));
  }, []);
  useEffect(() => {
    if (account.subjects.length) return;
    const onFocus = () => void onRefreshSubjects();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [account.subjects.length, onRefreshSubjects]);

  if (!account.subjects.length) {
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
            void onRefreshSubjects().finally(() => setRefreshing(false));
          }}
        >
          Refresh subjects
        </Button>
      </div>
    );
  }
  if (last === null) return null;

  const save = async (form: FormData) => {
    const subject_id = String(form.get("subject"));
    setPhase("saving");
    setError("");
    try {
      await unwrap(
        client(account.token).POST("/api/v1/cards", {
          body: {
            kind: "basic",
            choices: [],
            subject_id,
            front: String(form.get("front")),
            back: String(form.get("back")),
            source_quote: clip(selection.text, 1000),
            source_url: selection.url,
            source_title: selection.title,
          },
        }),
      );
      setPhase("saved");
      void browser.storage.local.set({ subject: subject_id });
    } catch (e) {
      if (isEnded(e)) return onEnded(account.token, e);
      setPhase("idle");
      setError(message(e));
    }
  };

  return (
    <section aria-labelledby="card" className="border-t border-border pt-4">
      <h2 id="card" className="mb-3 font-semibold">
        New flashcard
      </h2>
      {phase !== "saved" && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save(new FormData(e.currentTarget));
          }}
        >
          <Field label="Question">
            <textarea name="front" required rows={2} maxLength={2000} autoFocus className="control" />
          </Field>
          <Field label="Answer">
            <textarea name="back" required rows={5} maxLength={8000} defaultValue={selection.text} className="control" />
          </Field>
          <Field label="Subject">
            <select name="subject" defaultValue={account.subjects.some((s) => s.id === last) ? last : undefined} className="control">
              {account.subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          {error && <ErrorNotice>{error}</ErrorNotice>}
          <Button type="submit" variant="primary" busy={phase === "saving"}>
            Save flashcard
          </Button>
        </form>
      )}
      <p role="status" className="text-sm font-medium">
        {phase === "saved" && "Flashcard saved. It is due for review now."}
      </p>
      {phase === "saved" && (
        <a href={`${SERVER}/review`} target="_blank" rel="noreferrer" className={linkClass}>
          Review in MarginOwl
        </a>
      )}
    </section>
  );
}
