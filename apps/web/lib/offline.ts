import Dexie, { type EntityTable } from "dexie";
import { api, ApiError, onSessionEnded, unwrap, type Card, type DueCard } from "./api";

/** A review that the server has not confirmed. Without any text of the card, because it can outlive a sign-out. */
type Pending = { operation_id: string; user_id: string; card_id: string; rating: number; duration_ms: number; reviewed_at: number; hint_used?: boolean };
export type Review = Omit<Pending, "user_id" | "reviewed_at">;

type Meta = { key: "user" | "revision" | "cleanup"; id?: string; value?: number };

const db = new Dexie("marginowl") as Dexie & {
  cards: EntityTable<Card, "id">;
  outbox: EntityTable<Pending, "operation_id">;
  owner: EntityTable<Meta, "key">;
};
db.version(1).stores({ cards: "id", outbox: "operation_id, user_id", owner: "key" });

const WAIT = 8000;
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
  const stale = await db.transaction("rw", db.cards, db.owner, async () => {
    if ((await cleanup()) !== beforeCleanup) return true;
    if ((await db.owner.get("user"))?.id !== me.id) {
      await db.cards.clear();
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
  return sent;
}

type Due = { total: number; next_due_at: string | null; cards: DueCard[]; offline?: boolean };

const waitingCards = async (user = "") =>
  new Set((await db.outbox.where("user_id").equals(user).toArray()).map((r) => r.card_id));

/** shortcut: a card is reviewed once until the next sync, run FSRS in the browser if students stay offline for days */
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
  if (!user) return { ready: 0, waiting: 0 };
  return { ready: (await savedDue(null)).total, waiting: await db.outbox.where("user_id").equals(user).count() };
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

/** Removes the text of all cards from this device. Waiting reviews stay for the student they belong to. */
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
  await db.transaction("rw", db.cards, db.owner, async () => {
    await db.cards.clear();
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
