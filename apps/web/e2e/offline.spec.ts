import { expect, test, type Page } from "@playwright/test";
import { createSubject, signIn, uploadPdf } from "./helpers";

test.use({ serviceWorkers: "allow" });

async function addCards(page: Page, fronts: string[]) {
  const [subject] = await (await page.request.get("/api/v1/subjects")).json();
  const ids: string[] = [];
  for (const front of fronts) {
    const made = await page.request.post("/api/v1/cards", { data: { subject_id: subject.id, front, back: `Answer to ${front}` } });
    ids.push((await made.json()).id);
  }
  return ids;
}

/** What is stored on this device, read without the app's own code. */
const stored = (page: Page, table: "cards" | "outbox" | "documents" | "files") =>
  page.evaluate(
    (name) =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open("marginowl");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const count = open.result.transaction(name).objectStore(name).count();
          count.onsuccess = () => {
            open.result.close();
            resolve(count.result);
          };
        };
      }),
    table,
  );

async function readyOffline(page: Page, cards: number) {
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await expect.poll(() => stored(page, "cards")).toBe(cards);
}

async function review(page: Page) {
  await page.getByRole("button", { name: "Show answer" }).click();
  await page.getByRole("button", { name: /^Good/ }).click();
}

const reviews = async (page: Page) => (await (await page.request.get("/api/v1/progress")).json()).total_reviews;

test("cards are reviewed without a connection and counted once after it returns", async ({ page, context }) => {
  await signIn(page, "offline");
  await createSubject(page, "Biology");
  await addCards(page, ["One", "Two", "$x^2$"]);
  await readyOffline(page, 3);
  await page.close();

  await context.setOffline(true);
  page = await context.newPage();
  await page.goto("/"); // the review page is the offline landing page
  await expect(page).toHaveURL(/\/review$/);
  await expect(page.getByText("You are offline. 3 flashcards saved")).toBeVisible();
  await page.getByRole("button", { name: "Show answer" }).click();
  // Only the server can say when a card comes back.
  await expect(page.getByRole("button", { name: "Good", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Good", exact: true }).click();
  await expect(page.getByText("1 review is saved on this device")).toBeVisible();
  await page.reload();
  await expect(page.getByText("2 cards left")).toBeVisible();
  await review(page);
  await review(page);
  await expect(page.getByRole("heading", { name: "2 reviews done" })).toBeVisible();
  const used = await page.evaluate(() =>
    performance.getEntriesByType("resource").map((r) => new URL(r.name).pathname).filter((p) => p.startsWith("/_next/static/")),
  );
  expect(used.length).toBeGreaterThan(5);
  expect(await stored(page, "outbox")).toBe(3);

  await context.setOffline(false);
  await expect(page.getByText(/saved on this device/)).toHaveCount(0);
  expect(await stored(page, "outbox")).toBe(0);
  expect(await reviews(page)).toBe(3);
  await page.getByRole("button", { name: "Load next cards" }).click();
  await expect(page.getByText(/^Your next flashcard is due in/)).toBeVisible();

  const kept = await page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys()) for (const r of await (await caches.open(name)).keys()) urls.push(new URL(r.url).pathname);
    return urls;
  });
  expect(kept).toContain("/review");
  expect(kept).toEqual(expect.arrayContaining(used)); // the browser's own cache must not hide a missing file
  expect(kept.filter((u) => u !== "/review" && u !== "/offline" && !u.startsWith("/_next/static/"))).toEqual([]);
});

test("a session goes on when the connection drops, and a second device does not count twice", async ({ page, context, playwright }) => {
  await signIn(page, "offline");
  await createSubject(page, "Biology");
  const [first] = await addCards(page, ["One", "Two"]);
  await readyOffline(page, 2);
  await page.goto("/review");
  await expect(page.getByText("2 cards left")).toBeVisible();
  await context.setOffline(true);
  await review(page);
  await review(page);
  await expect(page.getByText("2 reviews are saved on this device")).toBeVisible();

  // Meanwhile another device reviews one of them while this browser stays offline. Both reviews happened,
  // so both count, and replaying the earlier Good before the later Again keeps the ~1 minute Again schedule.
  const otherDevice = await playwright.request.newContext({
    baseURL: new URL(page.url()).origin,
    storageState: await context.storageState(),
  });
  const otherReview = await (
    await otherDevice.post("/api/v1/reviews", { data: { operation_id: crypto.randomUUID(), card_id: first, rating: 1 } })
  ).json();
  await otherDevice.dispose();
  await context.setOffline(false);
  await expect.poll(() => stored(page, "outbox")).toBe(0);
  expect(await reviews(page)).toBe(3);
  const cards = await (await page.request.get("/api/v1/cards")).json();
  const card = cards.find((c: { id: string; due_at: string }) => c.id === first);
  expect(Math.abs(Date.parse(card.due_at) - Date.parse(otherReview.due_at))).toBeLessThan(60_000);
});

test("an open page keeps its content offline, and a card made just before is ready", async ({ page, context }) => {
  await signIn(page, "offline");
  await createSubject(page, "Biology");
  await readyOffline(page, 0);
  await page.getByRole("link", { name: "Flashcards" }).first().click();
  await page.getByRole("button", { name: "New flashcard" }).click();
  await page.getByRole("textbox", { name: "Question" }).fill("New one?");
  await page.getByRole("textbox", { name: /^Answer/ }).fill("Yes");
  await page.getByRole("button", { name: "Save flashcard" }).click();
  await expect.poll(() => stored(page, "cards")).toBe(1);

  await context.setOffline(true);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
  await page.waitForTimeout(5000); // longer than the retries of a request that fails
  await expect(page.getByText("New one?")).toBeVisible();
  await page.getByRole("link", { name: "Review offline" }).click();
  await review(page);
  await expect(page.getByRole("heading", { name: "1 review done" })).toBeVisible();
});

test("a review the server cannot save does not hold up the others", async ({ page }) => {
  await signIn(page, "offline");
  await createSubject(page, "Biology");
  const [broken] = await addCards(page, ["One", "Two"]);
  await readyOffline(page, 2);
  await page.route("**/api/v1/reviews", (route) =>
    route.request().postDataJSON().card_id === broken ? route.fulfill({ status: 500, json: {} }) : route.continue(),
  );
  await page.goto("/review");
  await review(page);
  await expect(page.getByText("1 review is saved on this device")).toBeVisible();
  await page.reload();
  await expect(page.getByText("1 card left")).toBeVisible();
  await review(page);
  await expect.poll(() => reviews(page)).toBe(1);
  // The server counts it before its reply lets this device remove it.
  await expect.poll(() => stored(page, "outbox")).toBe(1);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.reload();
  await expect.poll(() => reviews(page)).toBe(2);
});

test("another student never sees or sends what was saved on this device", async ({ page, context }) => {
  await signIn(page, "offline");
  await createSubject(page, "Biology");
  await addCards(page, ["Private"]);
  await readyOffline(page, 1);
  await page.goto("/review");
  await expect(page.getByText("1 card left")).toBeVisible();
  const cookies = await context.cookies();
  await context.setOffline(true);
  await review(page);
  await expect(page.getByText("1 review is saved on this device")).toBeVisible();

  // The session ends before the review was sent.
  await context.clearCookies();
  await context.setOffline(false);
  await expect(page).toHaveURL(/\/signin$/);
  await expect.poll(() => stored(page, "cards")).toBe(0);
  await signIn(page, "somebody-else");
  await readyOffline(page, 0);
  await expect(page.getByText(/saved on this device/)).toHaveCount(0);
  expect(await stored(page, "outbox")).toBe(1);
  expect(await reviews(page)).toBe(0);

  // It is sent once the first student is back.
  await page.getByRole("button", { name: "Account and settings" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/signin$/);
  await context.addCookies(cookies);
  await page.goto("/");
  await expect.poll(() => stored(page, "outbox")).toBe(0);
  expect(await reviews(page)).toBe(1);
});

for (const blocked of ["missing", "refused"]) {
  test(`a browser whose storage is ${blocked} can still sign in, review and delete the account`, async ({ page }) => {
    await page.addInitScript((how) => {
      const refuse = () => {
        throw new DOMException("The operation is insecure.", "SecurityError");
      };
      if (how === "missing") Object.defineProperty(window, "indexedDB", { value: undefined });
      else IDBFactory.prototype.open = refuse;
    }, blocked);
    await signIn(page, "no-storage");
    await createSubject(page, "Biology");
    await addCards(page, ["One"]);
    await page.goto("/review");
    await review(page);
    await expect(page.getByRole("heading", { name: "1 review done" })).toBeVisible();
    expect(await reviews(page)).toBe(1);
    await page.goto("/settings");
    await page.getByRole("button", { name: "Delete my account" }).click();
    const email = (await (await page.request.get("/api/v1/me")).json()).email;
    await page.getByLabel(/^Type .* to confirm$/).fill(email);
    await page.getByRole("button", { name: "Delete everything" }).click();
    await expect(page).toHaveURL(/\/signin$/);
    await expect(page.getByText("Could not clear saved cards")).toHaveCount(0);
  });
}

test("sign-in stops when saved cards cannot be cleared", async ({ page }) => {
  await signIn(page, "offline");
  await createSubject(page, "Biology");
  await addCards(page, ["Private"]);
  await readyOffline(page, 1);
  await page.addInitScript(() => {
    IDBObjectStore.prototype.clear = () => {
      throw new DOMException("Broken", "UnknownError");
    };
  });
  await page.goto("/signin");
  await page.getByLabel("Email").fill("somebody-else@example.com");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Could not clear saved cards from this device. Clear")).toBeVisible();
  await expect(page).toHaveURL(/\/signin$/);
  expect((await (await page.request.get("/api/v1/me")).json()).email).not.toBe("somebody-else@example.com");
});

test("the app can be installed", async ({ page }) => {
  await page.goto("/signin");
  const link = await page.locator('link[rel="manifest"]').getAttribute("href");
  const manifest = await (await page.request.get(link!)).json();
  expect(manifest).toMatchObject({ name: "MarginOwl", start_url: "/", display: "standalone" });
  for (const { src } of manifest.icons) expect((await page.request.get(src)).headers()["content-type"]).toBe("image/png");
});

test("repeat practice offline sends two different reviews exactly once", async ({ page, context }) => {
  await signIn(page, "repeat");
  await createSubject(page, "History");
  await addCards(page, ["One"]);
  await readyOffline(page, 1);
  await context.setOffline(true);
  await page.goto("/review");
  await review(page);
  await page.getByRole("button", { name: "Review saved cards again" }).click();
  await review(page);
  await expect.poll(() => stored(page, "outbox")).toBe(2);
  await context.setOffline(false);
  await expect.poll(() => reviews(page)).toBe(2);
  await expect.poll(() => stored(page, "outbox")).toBe(0);
  await page.reload();
  await expect(page.getByText(/^Your next flashcard/)).toBeVisible();
  expect(await reviews(page)).toBe(2);
});

test("a saved plan and PDF open offline and bookmark changes survive a restart", async ({ page, context }) => {
  test.setTimeout(180_000);
  await signIn(page, "reader");
  await createSubject(page, "Operating Systems");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await uploadPdf(page);
  await page.reload();
  await page.getByRole("button", { name: /Save .* for reading offline/ }).click();
  await expect(page.getByRole("button", { name: /Remove .* from this device/ })).toBeVisible({ timeout: 60000 });
  const [book] = await (await page.request.get("/api/v1/resources")).json();
  await page.goto("/plan");
  await page.getByLabel("Minutes a day").fill("20");
  await page.getByRole("button", { name: "Make my plan" }).click();
  await expect(page.getByRole("heading", { name: /^Today: About/ })).toBeVisible();
  await context.setOffline(true);
  await page.goto("/plan");
  await expect(page.getByRole("heading", { name: "Saved study plan" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Operating Systems/ }).first()).toBeVisible();
  await page.goto("/read/" + book.id);
  await expect(page.locator("canvas").first()).toBeVisible();
  await page.getByRole("button", { name: "Next page" }).click();
  await page.getByRole("button", { name: "Bookmark this page" }).click();
  await expect(page.getByRole("button", { name: "Remove bookmark" })).toBeEnabled();
  await page.close();
  page = await context.newPage();
  await page.goto("/offline");
  await page.getByRole("link", { name: /operating-systems.pdf/ }).click();
  await page.getByRole("button", { name: "Find and marks" }).click();
  await page.getByRole("button", { name: "Page 2" }).click();
  await expect(page.getByRole("button", { name: "Remove bookmark" })).toBeEnabled();
  await page.getByRole("link", { name: "Back to saved documents" }).click();
  await expect(page.getByRole("heading", { name: "Saved on this device" })).toBeVisible();
  await page.getByRole("link", { name: /operating-systems.pdf/ }).click();
  await expect(page.getByRole("button", { name: "Remove bookmark" })).toBeEnabled();
  await context.setOffline(false);
  const marks = async () => (await (await page.request.get("/api/v1/resources/" + book.id + "/marks")).json()).bookmarks;
  await expect.poll(marks).toEqual([2]);
  await context.setOffline(true);
  await page.getByRole("button", { name: "Remove bookmark" }).click();
  await expect(page.getByRole("button", { name: "Bookmark this page" })).toBeEnabled();
  await context.setOffline(false);
  await expect.poll(marks).toEqual([]);
  await page.goto("/signin");
  await expect.poll(() => stored(page, "documents")).toBe(0);
  expect(await stored(page, "files")).toBe(0);
  await signIn(page, "second-reader");
  await context.setOffline(true);
  await page.goto("/offline?plan=1");
  await expect(page.getByText(/Open your study plan online/)).toBeVisible();
  await expect(page.getByText(/Operating Systems/)).toHaveCount(0);
});

test("a page turned just before leaving is remembered offline", async ({ page, context }) => {
  await signIn(page, "position");
  await createSubject(page, "Operating Systems");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await uploadPdf(page);
  await page.reload();
  await page.getByRole("button", { name: /Save .* for reading offline/ }).click();
  await expect(page.getByRole("button", { name: /Remove .* from this device/ })).toBeVisible({ timeout: 60000 });
  await context.setOffline(true);
  for (const number of [2, 3, 4, 5]) {
    await page.goto("/offline");
    await page.getByRole("link", { name: /operating-systems.pdf/ }).click();
    await expect(page.getByLabel("Page number")).toHaveValue(String(number - 1));
    // Both clicks in one go, faster than any delay before saving.
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('[aria-label="Next page"]')!.click();
      setTimeout(() => window.location.assign("/offline"), 50);
    });
    await page.waitForURL(/\/offline$/);
    await expect(page.getByText(`Page ${number} of 100`)).toBeVisible();
  }
  await page.getByRole("link", { name: /operating-systems.pdf/ }).click();
  await expect(page.getByLabel("Page number")).toHaveValue("5");
});
