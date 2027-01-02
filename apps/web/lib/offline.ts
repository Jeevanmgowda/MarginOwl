import Dexie, { type EntityTable } from "dexie";
import { toDataUrl } from "./photo";
import { api, ApiError, errorMessage, onSessionEnded, sessionFetch, unwrap, type Card, type DueCard, type Marks, type Plan, type Resource } from "./api";

/** A review that the server has not confirmed. Without any text of the card, because it can outlive a sign-out. */
type Pending = { operation_id: string; user_id: string; card_id: string; rating: number; duration_ms: number; reviewed_at: number; hint_used?: boolean };
export type Review = Omit<Pending, "user_id" | "reviewed_at">;

/** A document the student chose to keep here. `unsent` is a page they reached offline. */
type Saved = {
  id: string;
  resource: Resource;
  marks: Marks;
  unsent?: number;
  positionRev?: number;
  bookmarkRev?: number;
  refreshRev?: number;
  pending?: Record<number, boolean>;
};

type Meta = { notes?: { title: string; body: string }[]; key: "notes" | "plan" | "user" | "revision" | "cleanup"; id?: string; value?: number; plan?: Plan; savedAt?: number };

const db = new Dexie("marginowl") as Dexie & {
  cards: EntityTable<Card, "id">;
  outbox: EntityTable<Pending, "operation_id">;
  owner: EntityTable<Meta, "key">;
  documents: EntityTable<Saved, "id">;
  files: EntityTable<{ id: string; file: Blob; version?: string }, "id">; // apart, so that a list never loads them
  pictures: EntityTable<{ id: string; file: Blob }, "id">; // of flashcards
};
db.version(1).stores({ cards: "id", outbox: "operation_id, user_id", owner: "key" });
db.version(2).stores({ documents: "id", files: "id" });
db.version(3).stores({ pictures: "id" });

const WAIT = 8000;
const DOWNLOAD = 180_000; // a whole document on a slow connection
const BATCH = 50; // like the server

/** A weak connection can hang for minutes. A late reply does no harm, because every review has its own id. */
const soon = <T>(call: Promise<T>) =>
  Promise.race([
    call,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new ApiError("The connection is too slow. Try again in a moment.", 0)), WAIT),
    ),
  ]);

const isOffline = (error: unknown) => error instanceof ApiError && error.status === 0;
/** The server may still accept the same review later. An ended session keeps it until the student signs in again. */
const canRetry = (error: unknown) =>
  !(error instanceof ApiError) || [0, 401, 408, 429].includes(error.status) || error.status >= 500;

const isServerFault = (error: unknown) => error instanceof ApiError && error.status >= 500;

/** A 404 can mean another student signed in while this review was on its way. */
async function cardIsGone(error: unknown, userId: string): Promise<boolean> {
  if (!(error instanceof ApiError) || error.status !== 404) return false;
  try {
    return (await soon(unwrap(api.GET("/api/v1/me")))).id === userId;
  } catch {
    return false;
  }
}

const KNOWN_USER = "marginowl:user";
const readKnownUser = () => {
  try {
    return localStorage.getItem(KNOWN_USER) ?? undefined;
  } catch {
    return undefined;
  }
};
const writeKnownUser = (id: string) => {
  try {
    localStorage.setItem(KNOWN_USER, id);
  } catch {
    // Storage may be blocked in strict private windows.
  }
};

const owner = async () => {
  const id = (await db.owner.get("user"))?.id;
  if (!id) return undefined;
  const known = readKnownUser();
  return known === undefined || known === id ? id : undefined;
};

const revision = async () => (await db.owner.get("revision"))?.value ?? 0;

const cleanup = async () => (await db.owner.get("cleanup"))?.value ?? 0;

const bumpRevision = async () => {
  await db.owner.put({ key: "revision", value: (await revision()) + 1 });
};

async function send({ operation_id, card_id, rating, duration_ms, reviewed_at, hint_used = false }: Omit<Pending, "user_id">) {
  const age_ms = Math.min(10 ** 13, Math.max(0, Date.now() - reviewed_at));
  const { due_at } = await soon(
    unwrap(api.POST("/api/v1/reviews", { body: { operation_id, card_id, rating, duration_ms, age_ms, hint_used } })),
  );
  return due_at;
}

/** Sends a review, or keeps it on this device until it can be sent. */
export async function rate(review: Review): Promise<void> {
  let reviewed_at = Date.now();
  // Some private windows have no storage. Reviewing online must still work there.
  const user_id = await owner().catch(() => undefined);
  if (!user_id) return void (await send({ ...review, reviewed_at }));
  let saved = false;
  try {
    await db.transaction("rw", db.outbox, db.owner, async () => {
      const existing = await db.outbox.get(review.operation_id);
      reviewed_at = existing?.reviewed_at ?? reviewed_at;
      await db.outbox.put({ ...review, user_id, reviewed_at });
      await bumpRevision();
    });
    saved = true;
  } catch {
    // Storage failed: still try sending online instead of dropping the review.
  }
  try {
    const due_at = await send({ ...review, reviewed_at });
    if (saved) {
      await db
        .transaction("rw", db.cards, db.owner, async () => {
          await db.cards.update(review.card_id, { due_at });
          await bumpRevision();
        })
        .catch(() => { });
    }
  } catch (error) {
    if (!saved) {
      const message = error instanceof Error ? error.message : "Could not send review.";
      throw new ApiError(
        `${message} The review was not saved on this device.`,
        error instanceof ApiError ? error.status : 0,
      );
    }
    if (isOffline(error) || isServerFault(error)) return;
    if (error instanceof ApiError && error.status === 404 && !(await cardIsGone(error, user_id))) return;
    if (!canRetry(error)) await db.outbox.delete(review.operation_id);
    throw error;
  }
  if (saved) await db.outbox.delete(review.operation_id);
}

/** Sends what is waiting, oldest first, and only for the student who is signed in now. */
async function flush(retries = 1): Promise<number> {
  const beforeCleanup = await cleanup();
  const me = await soon(unwrap(api.GET("/api/v1/me")));
  const stale = await db.transaction("rw", [db.cards, db.documents, db.files, db.pictures, db.owner], async () => {
    if ((await cleanup()) !== beforeCleanup) return true;
    if ((await db.owner.get("user"))?.id !== me.id) {
      await Promise.all([db.cards.clear(), db.documents.clear(), db.files.clear(), db.pictures.clear()]);
      await db.owner.delete("notes");
      await db.owner.delete("plan");
      await db.owner.put({ key: "user", id: me.id });
      await bumpRevision();
    }
    return false;
  });
  if (stale) return retries > 0 ? flush(retries - 1) : 0;
  writeKnownUser(me.id);
  const waiting = await db.outbox.where("user_id").equals(me.id).sortBy("reviewed_at");
  let sent = 0;
  for (const review of waiting) {
    try {
      const due_at = await send(review);
      await db.transaction("rw", db.cards, db.owner, async () => {
        await db.cards.update(review.card_id, { due_at });
        await bumpRevision();
      });
    } catch (error) {
      if (isServerFault(error)) continue; // it stays, and must not hold up the others
      if (canRetry(error)) throw error;
      if (error instanceof ApiError && error.status === 404 && !(await cardIsGone(error, me.id))) throw error;
      // Its card was deleted, so there is nothing left to schedule.
    }
    await db.outbox.delete(review.operation_id);
    sent++;
  }
  return sent;
}

/** Sends waiting reviews, then saves every card for reviewing offline. Returns how many reviews were sent. */
export async function sync(): Promise<number> {
  const startCleanup = await cleanup();
  const sent = await flush();
  const snapshot = await db.transaction("rw", db.owner, async () => {
    if ((await cleanup()) !== startCleanup) return null;
    const next = (await revision()) + 1;
    await db.owner.put({ key: "revision", value: next }); // an older download that is still running is dropped
    return { before: next, beforeUser: await owner() };
  });
  if (!snapshot) return sent;
  const { before, beforeUser } = snapshot;
  const cards = await soon(unwrap(api.GET("/api/v1/cards")));
  await db.transaction("rw", db.cards, db.owner, async () => {
    if ((await cleanup()) !== startCleanup || (await revision()) !== before || (await owner()) !== beforeUser) return;
    await db.cards.clear();
    await db.cards.bulkPut(cards);
  });
  await keepPictures(cards).catch(() => {}); // cards without their picture say so, and the next sync tries again
  return sent;
}

/** Saves the pictures of cards for offline reviews, and removes those that no card needs. */
async function keepPictures(cards: Card[]) {
  const [user, startCleanup] = [await owner(), await cleanup()];
  const wanted = new Set(cards.flatMap((c) => c.picture?.id ?? []));
  const saved = await db.pictures.toCollection().primaryKeys();
  await db.pictures.bulkDelete(saved.filter((id) => !wanted.has(id)));
  for (const id of wanted) {
    if (saved.includes(id)) continue;
    const file = await download(`card-images/${id}`);
    const kept = await db.transaction("rw", db.pictures, db.owner, async () => {
      if (!user || (await owner()) !== user || (await cleanup()) !== startCleanup) return false;
      await db.pictures.put({ id, file });
      return true;
    });
    if (!kept) return;
  }
}

/** The picture of a card as an address to show, from this device when it is saved here. */
export async function cardPicture(id: string): Promise<string> {
  const saved = (await owner().catch(() => undefined)) && (await db.pictures.get(id));
  return toDataUrl(saved ? saved.file : await download(`card-images/${id}`));
}

/** Reading offline needs the service worker, which only a built app has. */
export const canKeep = async () =>
  "serviceWorker" in navigator && !!(await navigator.serviceWorker.getRegistration())?.active && !!(await owner().catch(() => undefined));

/** Character maps and fonts that some PDFs need. They only change with the viewer, so they outlive a new build. */
async function keepViewer() {
  const list = "/pdfjs/files.json";
  const { version, files }: { version: string; files: string[] } = await (await fetch(list)).json();
  const name = `pdfjs-${version}`;
  const cache = await caches.open(name);
  if (!(await cache.match(list))) {
    await cache.addAll(files);
    await cache.add(list); // last, so it stands for all of them
  }
  for (const old of await caches.keys()) if (old.startsWith("pdfjs-") && old !== name) await caches.delete(old);
}

export const downloadFile = (id: string, signal?: AbortSignal) => download(`resources/${id}/file`, signal);

async function download(path: string, signal?: AbortSignal): Promise<Blob> {
  let response;
  try {
    response = await sessionFetch(new Request(new URL(`/api/v1/${path}`, window.location.origin), { signal }));
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError("You appear to be offline. Check your connection and try again.", 0);
  }
  if (!response.ok) throw new ApiError(errorMessage(null, response.status), response.status);
  return response.blob();
}

export async function savedNotes() {
  return db.transaction("r", db.owner, async () => {
    const row = await db.owner.get("notes");
    return row?.id && row.id === await owner() ? row.notes ?? [] : [];
  });
}

export async function loadNotes() {
  const epoch = await cleanup().catch(() => undefined);
  const startUser = await owner().catch(() => undefined);
  const savedAt = Date.now();
  const [all, me] = await Promise.all([
    unwrap(api.GET("/api/v1/notes")),
    unwrap(api.GET("/api/v1/me")).catch(() => undefined),
  ]);
  if (me && epoch !== undefined) {
    const notes = all.map(n => {
      const { title, body } = n.versions[n.versions.length - 1]!;
      return { title, body };
    });
    await db.transaction("rw", db.owner, async () => {
      if (epoch !== await cleanup()) return;
      const currentUser = await owner();
      if (currentUser !== me.id || (startUser && startUser !== me.id)) return;
      if (((await db.owner.get("notes"))?.savedAt ?? 0) > savedAt) return;
      await db.owner.put({ key: "notes", id: me.id, notes, savedAt });
    }).catch(() => undefined); // Online editing still works if local storage is full.
  }
  return all;
}

export async function savedPlan() {
  return db.transaction("r", db.owner, async () => {
    const row = await db.owner.get("plan");
    return row?.id && row.id === await owner() ? row : undefined;
  });
}

export async function loadPlan() {
  const epoch = await cleanup().catch(() => undefined);
  const startUser = await owner().catch(() => undefined);
  const savedAt = Date.now();
  const plan = await unwrap(api.GET("/api/v1/plan", { params: { query: { tz: Intl.DateTimeFormat().resolvedOptions().timeZone } } }));
  if (epoch !== undefined) {
    await db.transaction("rw", db.owner, async () => {
      if (epoch !== await cleanup()) return;
      const currentUser = await owner();
      if (!currentUser || (startUser && startUser !== currentUser)) return;
      if (((await db.owner.get("plan"))?.savedAt ?? 0) > savedAt) return;
      await db.owner.put({ key: "plan", id: currentUser, plan, savedAt });
    }).catch(() => undefined); // A full device must not prevent viewing the online plan.
  }
  return plan;
}

function localMarks(marks: Marks, pending: Saved["pending"]) {
  const pages = new Set(marks.bookmarks);
  for (const [page, on] of Object.entries(pending ?? {})) {
    if (on) pages.add(Number(page));
    else pages.delete(Number(page));
  }
  return { ...marks, bookmarks: [...pages].sort((a, b) => a - b) };
}

function sendBookmark(resource_id: string, page: number, on: boolean) {
  const params = { path: { resource_id, page } };
  return soon(unwrap(on
    ? api.PUT("/api/v1/resources/{resource_id}/bookmarks/{page}", { params })
    : api.DELETE("/api/v1/resources/{resource_id}/bookmarks/{page}", { params })));
}

const bookmarkFlushes = new Map<string, Promise<void>>();

async function drainBookmarks(id: string) {
  const [user, startCleanup] = await db.transaction("r", db.owner, async () => [await owner(), await cleanup()]);
  if (!user) return;
  const stillSame = async () => (await owner()) === user && (await cleanup()) === startCleanup;
  while (true) {
    if (!(await stillSame())) return;
    const entry = Object.entries((await db.documents.get(id))?.pending ?? {})[0];
    if (!entry) return;
    const page = Number(entry[0]);
    const on = entry[1];
    if (!(await stillSame())) return;
    try {
      await sendBookmark(id, page, on);
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
      return; // syncDocuments removes deleted documents
    }
    const ok = await db.transaction("rw", db.documents, db.owner, async () => {
      if (!(await stillSame())) return false;
      const current = (await db.documents.get(id))?.pending;
      if (current?.[page] !== on) return true;
      delete current[page];
      await db.documents.update(id, { pending: current });
      return true;
    });
    if (!ok) return;
  }
}

function flushBookmarks(id: string): Promise<void> {
  const existing = bookmarkFlushes.get(id);
  const next = (existing ? existing.catch(() => undefined) : Promise.resolve())
    .then(() => drainBookmarks(id))
    .finally(() => {
      if (bookmarkFlushes.get(id) === next) bookmarkFlushes.delete(id);
    });
  bookmarkFlushes.set(id, next);
  return next;
}

export async function setBookmark(id: string, page: number, on: boolean) {
  const kept = await db.transaction("rw", db.owner, db.documents, async () => {
    if (!(await owner())) return false;
    const doc = await db.documents.get(id);
    if (!doc) return false;
    const pending = { ...doc.pending, [page]: on };
    await db.documents.update(id, {
      pending,
      marks: localMarks(doc.marks, pending),
      bookmarkRev: (doc.bookmarkRev ?? 0) + 1,
    });
    return true;
  }).catch(() => false);
  if (!kept) {
    if (!navigator.onLine) throw new Error("Download this document while online to bookmark it offline.");
    await sendBookmark(id, page, on);
  } else if (navigator.onLine) {
    await flushBookmarks(id).catch((error) => { if (!canRetry(error)) throw error; });
  }
}

const loadMarks = (resource_id: string) =>
  unwrap(api.GET("/api/v1/resources/{resource_id}/marks", { params: { path: { resource_id } } }));

export async function keepDocument(resource: Resource) {
  const [user, startCleanup] = [await owner(), await cleanup()];
  const { id } = resource;
  const [file, marks] = await Promise.all([downloadFile(id), loadMarks(id), keepViewer()]);
  try {
    await db.transaction("rw", db.documents, db.files, db.owner, async () => {
      // The student may have signed out during the download.
      if (!user || (await owner()) !== user || (await cleanup()) !== startCleanup) throw new Error("Sign in again to save this document.");
      await db.files.put({ id, file, version: resource.file_version });
      await db.documents.put({ id, resource, marks });
    });
  } catch (error) {
    if (!/quota/i.test(`${(error as Error).name} ${(error as { inner?: Error }).inner?.name}`)) throw error;
    throw new Error("There is not enough space on this device for that document.");
  }
  void navigator.storage?.persist?.(); // asks the browser not to clear it when space runs low
}

export const dropDocument = (id: string) =>
  db.transaction("rw", db.documents, db.files, async () => {
    await db.documents.delete(id);
    await db.files.delete(id);
  });

export async function savedDocuments(): Promise<Resource[]> {
  if (!(await owner().catch(() => undefined))) return [];
  return (await db.documents.toArray()).map((d) => d.resource);
}

/** The pages never change, so a saved file is used without asking the server. */
export async function documentFile(id: string, signal?: AbortSignal): Promise<Blob> {
  const saved = (await owner().catch(() => undefined)) && (await db.files.get(id));
  return saved ? saved.file : downloadFile(id, signal);
}

/** What the server says, or the copy on this device when it cannot be reached. */
export async function orSaved<K extends "resource" | "marks">(id: string, part: K, load: () => Promise<Saved[K]>): Promise<Saved[K]> {
  const [user, startCleanup, saved] = await db
    .transaction("r", db.owner, db.documents, async () => {
      const currentUser = await owner();
      if (!currentUser) return [undefined, 0, undefined] as const;
      return [currentUser, await cleanup(), await db.documents.get(id)] as const;
    })
    .catch(() => [undefined, 0, undefined] as const);
  if (!user || !saved) return load();
  const stillSame = async () => (await owner()) === user && (await cleanup()) === startCleanup;
  const startRev = saved.positionRev ?? 0;
  const startBookmarkRev = saved.bookmarkRev ?? 0;
  try {
    const fresh = await soon(load());
    return await db.transaction("rw", db.documents, db.owner, async () => {
      // Never puts back a copy that was removed or cleared meanwhile.
      if (!(await stillSame())) return fresh;
      const current = await db.documents.get(id);
      if (!current) return fresh;
      if (part === "resource" && (current.unsent !== undefined || (current.positionRev ?? 0) !== startRev)) {
        const page = current.unsent !== undefined ? current.unsent : current.resource.last_page;
        const next = { ...(fresh as Resource), last_page: page };
        await db.documents.update(id, { resource: next });
        return next as Saved[K];
      }
      if (part === "marks") {
        const serverMarks = fresh as Marks;
        const marks =
          (current.bookmarkRev ?? 0) !== startBookmarkRev
            ? { ...serverMarks, bookmarks: current.marks.bookmarks }
            : localMarks(serverMarks, current.pending);
        await db.documents.update(id, { marks });
        return marks as Saved[K];
      }
      await db.documents.update(id, { [part]: fresh } as object);
      return fresh;
    });
  } catch (error) {
    if (isOffline(error) || isServerFault(error)) {
      const valid = await db
        .transaction("r", db.owner, db.documents, async () => (await stillSame()) && !!(await db.documents.get(id)))
        .catch(() => false);
      if (valid) return saved[part];
    }
    throw error;
  }
}

/** Remembers a page reached on this device. It is sent with the next sync until confirmed. */
export async function keepPosition(id: string, last_page: number, sent = false) {
  await db.transaction("rw", db.documents, async () => {
    const saved = await db.documents.get(id);
    if (!saved) return;
    if (sent) {
      if (saved.unsent === last_page) await db.documents.update(id, { unsent: undefined });
      else if (saved.unsent === undefined) {
        await db.documents.update(id, {
          resource: { ...saved.resource, last_page },
          positionRev: (saved.positionRev ?? 0) + 1,
        });
      }
      return;
    }
    await db.documents.update(id, {
      resource: { ...saved.resource, last_page },
      unsent: last_page,
      positionRev: (saved.positionRev ?? 0) + 1,
    });
  });
}

let documentSync: Promise<void> | null = null;

/** Sends pages reached offline, and brings the saved copies up to date. */
export function syncDocuments(): Promise<void> {
  const previous = documentSync;
  const next = (previous ? previous.catch(() => undefined) : Promise.resolve())
    .then(() => runSyncDocuments())
    .finally(() => {
      if (documentSync === next) documentSync = null;
    });
  documentSync = next;
  return next;
}

async function runSyncDocuments(retries = 1): Promise<void> {
  const [user, startCleanup] = await db.transaction("r", db.owner, async () => [await owner(), await cleanup()]);
  if (!user || !(await db.documents.count())) return;
  const stillSame = async () => (await owner()) === user && (await cleanup()) === startCleanup;
  await keepViewer();
  for (const { id, pending, unsent: page } of await db.documents.toArray()) {
    if (pending) await flushBookmarks(id);
    if (!page) continue;
    if (!(await stillSame())) return;
    const params = { path: { resource_id: id } };
    // A 404 means the document is gone, and it is removed below.
    await soon(unwrap(api.PUT("/api/v1/resources/{resource_id}/position", { params, body: { page } }))).catch((error) => {
      if (canRetry(error)) throw error;
    });
    const ok = await db.transaction("rw", db.documents, db.owner, async () => {
      if (!(await stillSame())) return false;
      await db.documents.where({ id }).and((d) => d.unsent === page).modify({ unsent: undefined });
      return true;
    });
    if (!ok) return;
  }
  if (!(await stillSame())) return;
  const startDocs = await db.documents.toArray();
  const startRevs = new Map(startDocs.map((d) => [d.id, d.positionRev ?? 0]));
  const startRefreshRevs = new Map(startDocs.map((d) => [d.id, d.refreshRev ?? 0]));
  const listed = new Map((await soon(unwrap(api.GET("/api/v1/resources")))).map((r) => [r.id, r]));
  if (!(await stillSame())) return;
  for (const { id } of await db.documents.toArray()) {
    if (!(await stillSame())) return;
    const resource = listed.get(id);
    if (!resource) {
      const ok = await db.transaction("rw", db.documents, db.files, db.owner, async () => {
        if (!(await stillSame())) return false;
        await db.documents.delete(id);
        await db.files.delete(id);
        return true;
      });
      if (!ok) return;
    } else {
      const startBookmarkRev = (await db.documents.get(id))?.bookmarkRev ?? 0;
      const startRefreshRev = startRefreshRevs.get(id) ?? 0;
      const marks = await soon(loadMarks(id));
      // Recognising more pages of a scan gives the server a new file (and file_version).
      const old = await db.files.get(id);
      const readable = resource.status === "ready" || resource.status === "partial";
      const stale = resource.file_version
        ? old?.version !== resource.file_version
        : old?.file.size !== resource.size_bytes;
      const file =
        readable && stale
          ? await downloadFile(id, AbortSignal.timeout(DOWNLOAD)).catch(() => undefined) // the next sync tries again
          : undefined;
      const commit = (withFile: boolean) =>
        db.transaction("rw", db.documents, db.files, db.owner, async (): Promise<"ok" | "stopped" | "conflict"> => {
          if (!(await stillSame())) return "stopped";
          const current = await db.documents.get(id);
          if (!current) return "ok";
          if ((current.refreshRev ?? 0) !== startRefreshRev) return "conflict";
          if (withFile && file && (await db.files.get(id))) {
            await db.files.put({ id, file, version: resource.file_version });
          }
          const changed = current.unsent !== undefined || (current.positionRev ?? 0) !== (startRevs.get(id) ?? 0);
          const next = changed
            ? { ...resource, last_page: current.unsent !== undefined ? current.unsent : current.resource.last_page }
            : resource;
          const nextMarks =
            (current.bookmarkRev ?? 0) !== startBookmarkRev
              ? { ...marks, bookmarks: current.marks.bookmarks }
              : localMarks(marks, current.pending);
          await db.documents.update(id, { resource: next, marks: nextMarks, refreshRev: startRefreshRev + 1 });
          return "ok";
        });
      let result: "ok" | "stopped" | "conflict" = "ok";
      try {
        result = await commit(true);
      } catch (error) {
        if (!file || !/quota/i.test(`${(error as Error).name} ${(error as { inner?: Error }).inner?.name}`)) throw error;
        result = await commit(false);
      }
      if (result === "stopped") return;
      if (result === "conflict") {
        if (retries > 0) return runSyncDocuments(retries - 1);
        throw new ApiError("Document sync conflicted with another update. Try again.", 409);
      }
    }
  }
}

type Due = { total: number; next_due_at: string | null; cards: DueCard[]; offline?: boolean };

const waitingCards = async (user = "") =>
  new Set((await db.outbox.where("user_id").equals(user).toArray()).map((r) => r.card_id));

/** Extra practice stays separate from due counts. The server replays each rating in time order. */
export async function repeatCards(deckId: string | null): Promise<Due> {
  return db.transaction("r", db.owner, db.cards, db.outbox, () => practiceBatch(deckId));
}

async function practiceBatch(deckId: string | null): Promise<Due> {
  const user = await owner();
  if (!user) throw new Error("Sign in again to review saved cards.");
  const waiting = await db.outbox.where("user_id").equals(user).sortBy("reviewed_at");
  const latest = new Map(waiting.map((r) => [r.card_id, r.reviewed_at]));
  const cards = (await db.cards.toArray()).filter((c) => latest.has(c.id) && (!deckId || c.deck_id === deckId));
  if (!cards.length) throw new Error("No pending reviews in this deck. Switch to all cards to practise another deck.");
  cards.sort((a, b) => latest.get(a.id)! - latest.get(b.id)!);
  return {
    total: Math.min(BATCH, cards.length), next_due_at: null, offline: true,
    cards: cards.slice(0, BATCH).map((c) => ({ ...c, next_intervals: {} }))
  };
}

async function savedDue(deckId: string | null): Promise<Due> {
  const waiting = await waitingCards(await owner());
  const mine = (await db.cards.toArray()).filter((c) => !waiting.has(c.id) && (!deckId || c.deck_id === deckId));
  mine.sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at));
  const due = mine.filter((c) => Date.parse(c.due_at) <= Date.now());
  return {
    total: due.length,
    next_due_at: mine[due.length]?.due_at ?? null,
    cards: due.slice(0, BATCH).map((c) => ({ ...c, next_intervals: {} })), // only the server can work these out
    offline: true,
  };
}

/** Due cards from the server, or the ones saved on this device when it cannot be reached. */
export async function dueCards(deckId: string | null, fetchDue: () => Promise<Due>): Promise<Due> {
  const user = await owner().catch(() => undefined);
  try {
    // Otherwise the server would offer cards again that were already reviewed here.
    if (user && (await waitingCards(user)).size) await flush();
    const due = await soon(fetchDue());
    // The server still offers a card whose review it could not save.
    const waiting = user ? await waitingCards(user) : new Set();
    const cards = due.cards.filter((c) => !waiting.has(c.id));
    // If queued reviews fill the whole batch, pull the remaining eligible cards from the local cache.
    if (waiting.size && !cards.length && due.total > due.cards.length) {
      const saved = await savedDue(deckId);
      if (saved.cards.length) return saved;
    }
    return { ...due, cards, total: due.total - (due.cards.length - cards.length) };
  } catch (error) {
    if (!user || !(isOffline(error) || isServerFault(error))) throw error;
    return savedDue(deckId);
  }
}

export async function localCounts() {
  const user = await owner().catch(() => undefined);
  if (!user) return { ready: 0, documents: 0, waiting: 0 };
  return { ready: (await savedDue(null)).total, documents: await db.documents.count(), waiting: await db.outbox.where("user_id").equals(user).count() };
}

/** Treat storage as empty only when IndexedDB is unavailable or blocked with no recorded user; otherwise propagate errors. */
const hasStorage = async () => {
  if (typeof indexedDB === "undefined") return false;
  try {
    await db.open();
    return true;
  } catch (error) {
    // Without a known student, owner() keeps any card that is still stored out of reach, so signing in is safe.
    if (!readKnownUser() && (error as { name?: string })?.name === "SecurityError") return false;
    throw error;
  }
};

/** Removes all cards and documents from this device. Waiting reviews stay for the student they belong to. */
export async function forgetCards() {
  let ok = false;
  try {
    ok = await hasStorage();
  } catch (error) {
    writeKnownUser("");
    throw error;
  }
  writeKnownUser("");
  if (!ok) return;
  await db.transaction("rw", [db.cards, db.documents, db.files, db.pictures, db.owner], async () => {
    await Promise.all([db.cards.clear(), db.documents.clear(), db.files.clear(), db.pictures.clear()]);
    await db.owner.delete("plan");
    await db.owner.delete("notes");
    await db.owner.delete("user");
    await db.owner.put({ key: "cleanup", value: (await cleanup()) + 1 });
    await bumpRevision();
  });
}

onSessionEnded(() => forgetCards());

/** After an account is deleted. Another student's waiting reviews stay. */
export async function forgetStudent(id: string) {
  await forgetCards();
  if (await hasStorage()) await db.outbox.where("user_id").equals(id).delete();
}
