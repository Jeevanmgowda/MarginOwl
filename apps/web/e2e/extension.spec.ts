import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { chromium, expect, test as base, type BrowserContext, type Page } from "@playwright/test";
import { createSubject, PDF, signIn, uploadPdf } from "./helpers";

const FOLDER = path.join(__dirname, "../../extension/dist/chrome-mv3");
const PASSAGE = "Four conditions must hold at the same time for a deadlock.";

// Each test starts and closes its own browser, which can take a minute on a busy machine.
base.describe.configure({ timeout: 240_000 });

/** A browser with the extension installed, the way "Load unpacked" does it. */
const test = base.extend<{ context: BrowserContext; panelUrl: string }>({
  context: async ({ channel, baseURL }, provide) => {
    const context = await chromium.launchPersistentContext("", {
      channel: channel ?? "chromium",
      baseURL,
      viewport: { width: 1280, height: 800 },
      ignoreDefaultArgs: ["--disable-extensions"],
      args: ["--enable-unsafe-extension-debugging"],
    });
    await provide(context);
    await context.close();
  },
  panelUrl: async ({ context }, provide) => {
    const session = await context.browser()!.newBrowserCDPSession();
    const { id } = (await session.send("Extensions.loadUnpacked" as never, { path: FOLDER } as never)) as { id: string };
    await provide(`chrome-extension://${id}/sidepanel.html`);
  },
});

/** Does what the right-click menu does. The menu itself belongs to the browser, so a test cannot click it. */
async function choose(context: BrowserContext, menuItemId: "explain" | "card" | "pdf", selectionText = PASSAGE, linkUrl?: string) {
  const worker = context.serviceWorkers().find((w) => w.url().startsWith("chrome-extension:")) ?? (await context.waitForEvent("serviceworker"));
  await worker.evaluate(
    async ([id, text, link]) => {
      const chrome = (globalThis as unknown as { chrome: Record<string, any> }).chrome; // eslint-disable-line @typescript-eslint/no-explicit-any
      const [window] = await chrome.windows.getAll();
      const tab = { windowId: window.id, title: "Deadlock basics", url: "https://example.com/os?week=3#top" };
      chrome.contextMenus.onClicked.dispatch({ menuItemId: id, selectionText: text, pageUrl: tab.url, linkUrl: link }, tab);
    },
    [menuItemId, selectionText, linkUrl] as const,
  );
}

/** Presses the real button in the browser's toolbar, which also gives the extension access to that tab. */
async function pressButton(context: BrowserContext, panelUrl: string, page: Page) {
  await page.bringToFront(); // the button belongs to the tab in front
  const session = await context.browser()!.newBrowserCDPSession();
  const { targetInfos } = await session.send("Target.getTargets", { filter: [{ type: "tab" }] });
  const { targetId } = targetInfos.find((t) => t.url === page.url())!;
  await session.send("Extensions.triggerAction" as never, { id: new URL(panelUrl).host, targetId } as never);
}

/** A course site that only gives its files to somebody who signed in. */
async function courseSite(): Promise<{ url: string; server: Server }> {
  let once = 0;
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url!, "http://localhost");
    const signedIn = request.headers.cookie?.includes("course=1");
    if (pathname === "/login") {
      response.setHeader("Set-Cookie", "course=1; HttpOnly; SameSite=Lax");
      response.setHeader("Content-Type", "text/html");
      return response.end("<title>Course</title><p id=text>Paging divides memory into frames.</p>");
    }
    if (pathname === "/huge.pdf" && once) {
      // Without a length, so the size is only known while reading. It never ends by itself.
      response.setHeader("Content-Type", "application/pdf");
      const more = () => {
        while (!response.destroyed && response.write(Buffer.alloc(1024 ** 2)));
      };
      response.on("drain", more);
      return more();
    }
    if (pathname === "/viewer") {
      response.setHeader("Content-Type", "text/html");
      const other = request.url!.includes("other");
      const src = other ? `http://127.0.0.1:${(server.address() as AddressInfo).port}/public/Week%204.pdf` : "/files/Week%204.pdf";
      return response.end(`<title>Week 4</title><iframe src="${src}" width="600" height="600"></iframe>`);
    }
    const isPublicPdf = pathname.startsWith("/public/") && pathname.endsWith(".pdf");
    if (!pathname.endsWith(".pdf") || (!isPublicPdf && !signedIn) || (pathname === "/once.pdf" && once++)) {
      response.setHeader("Content-Type", "text/html");
      return response.end("<p>Sign in</p>");
    }
    response.setHeader("Content-Type", "application/pdf");
    response.end(readFileSync(PDF));
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  return { url: `http://localhost:${(server.address() as AddressInfo).port}`, server };
}

async function connect(context: BrowserContext, panel: Page) {
  const popup = context.waitForEvent("page");
  await panel.getByRole("button", { name: "Connect" }).click();
  const consent = await popup;
  await consent.getByRole("button", { name: "Connect" }).click();
  await expect(panel.getByText(/^Connected as/)).toBeVisible();
}

test("the extension connects, explains a selection and saves it as a flashcard", async ({ context, panelUrl }) => {
  const page = await context.newPage();
  await signIn(page, "extension");
  await createSubject(page, "Operating Systems");
  const panel = await context.newPage();
  await panel.goto(panelUrl);
  await connect(context, panel);

  await choose(context, "explain");
  await expect(panel.getByRole("blockquote")).toHaveText(PASSAGE);
  await expect(panel.getByText("Demo answer.")).toBeVisible();
  await expect(panel.getByText("From general knowledge.")).toBeVisible();
  // Opening the panel again shows the text, but does not use up another answer.
  await panel.reload();
  await expect(panel.getByRole("button", { name: "Explain", exact: true })).toBeVisible();
  const usage = await (await page.request.get("/api/v1/usage")).json();
  expect(usage.ai_responses_today).toBe(1);

  await choose(context, "card");
  await panel.getByLabel("Question").fill("What does a deadlock need?");
  await expect(panel.getByLabel("Answer")).toHaveValue(PASSAGE);
  await panel.getByRole("button", { name: "Save flashcard" }).click();
  await expect(panel.getByText("Flashcard saved.")).toBeVisible();

  await page.goto("/review");
  await expect(page.getByText("What does a deadlock need?")).toBeVisible();
  await page.getByRole("button", { name: "Show answer" }).click();
  const source = page.getByRole("link", { name: /^Deadlock basics/ });
  await expect(source).toHaveAttribute("href", "https://example.com/os?week=3#top");

  // Disconnecting on the website ends it here too.
  await page.goto("/settings");
  await page.getByRole("button", { name: /^Disconnect/ }).click();
  await expect(page.getByText("No browser is connected.")).toBeVisible();
  await panel.getByRole("button", { name: "Explain", exact: true }).click();
  await expect(panel.getByText("This extension is no longer connected.")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Connect" })).toBeVisible();
});

test("connecting can go through sign-in, be refused, and be ended in the panel", async ({ context, panelUrl }) => {
  const panel = await context.newPage();
  await panel.goto(panelUrl);
  let popup = context.waitForEvent("page");
  await panel.getByRole("button", { name: "Connect" }).click();
  let consent = await popup;
  await consent.getByLabel("Email").fill(`extension-${crypto.randomUUID().slice(0, 8)}@example.com`);
  await consent.getByRole("button", { name: "Sign in" }).click();
  await expect(consent.getByRole("heading", { name: "Connect the browser extension?" })).toBeVisible();
  await consent.getByRole("button", { name: "Cancel" }).click();
  await expect(panel.getByText("MarginOwl was not connected.")).toBeVisible();

  popup = context.waitForEvent("page");
  await panel.getByRole("button", { name: "Connect" }).click();
  consent = await popup;
  await consent.getByRole("button", { name: "Connect" }).click();
  await expect(panel.getByText(/^Connected as extension-/)).toBeVisible();
  await choose(context, "card");
  await expect(panel.getByText("Create a subject first.")).toBeVisible();
  await context.request.post("/api/v1/subjects", { data: { name: "Biology" } });
  await panel.getByRole("button", { name: "Refresh subjects" }).click();
  await expect(panel.getByLabel("Subject")).toContainText("Biology");
  await panel.getByRole("button", { name: "Disconnect" }).click();
  await expect(panel.getByRole("button", { name: "Connect" })).toBeVisible();
  const left = await (await context.request.get("/api/v1/me/extensions")).json();
  expect(left).toEqual([]);
});

test("a selection is found in the student's documents, and kept without a card", async ({ context, panelUrl }) => {
  const page = await context.newPage();
  await signIn(page, "extension");
  await createSubject(page, "Operating Systems");
  const panel = await context.newPage();
  await panel.goto(panelUrl);
  await connect(context, panel);
  await choose(context, "card", "A deadlock leaves a set of processes blocked, each holding a resource.");
  await panel.getByLabel("Question").fill("Half a question");
  await panel.getByRole("button", { name: "Find in my documents" }).click();
  await expect(panel.getByText("You have no documents to search yet.")).toBeVisible();
  await uploadPdf(page);
  await panel.reload();
  await panel.getByRole("button", { name: "Find in my documents" }).click();
  await expect(panel.getByText("In your documents", { exact: true })).toBeVisible();
  const found = panel.getByRole("link", { name: "operating-systems.pdf, page 85" });
  await expect(found).toHaveAttribute("href", /\/read\/[\w-]+\?page=85$/);

  await panel.getByRole("button", { name: "Save passage only" }).click();
  await panel.getByRole("button", { name: "Save passage", exact: true }).click();
  await expect(panel.getByText("Passage saved.")).toBeVisible();
  await page.goto((await panel.getByRole("link", { name: "Open it in your library" }).getAttribute("href"))!);
  await expect(page.getByRole("blockquote")).toHaveText(/^A deadlock leaves/);
  await expect(page.getByRole("link", { name: /^Deadlock basics/ })).toHaveAttribute("href", "https://example.com/os?week=3#top");
  await page.getByRole("button", { name: "Make a flashcard" }).click();
  await page.getByRole("textbox", { name: "Question" }).fill("What does a deadlock leave?");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Flashcard saved.")).toBeVisible();
  const [card] = await (await page.request.get("/api/v1/cards")).json();
  expect(card.source_url).toBe("https://example.com/os?week=3#top");
  await page.getByRole("button", { name: /^Delete passage/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete passage" }).click();
  await expect(page.getByRole("heading", { name: "Saved passages" })).toHaveCount(0);
});

test("limits and long selections are explained", async ({ context, panelUrl }) => {
  const page = await context.newPage();
  await signIn(page, "extension");
  await createSubject(page, "Operating Systems");
  const panel = await context.newPage();
  await panel.goto(panelUrl);
  await connect(context, panel);
  await context.route("**/api/v1/extension/explain", (route) =>
    route.fulfill({ status: 429, json: { detail: "You have used today's 30 AI answers." } }),
  );
  await choose(context, "explain", "word ".repeat(1000));
  await expect(panel.getByText("You have used today's 30 AI answers.")).toBeVisible();
  await expect(panel.getByText("Only the first 4,000 characters are used.")).toBeVisible();
  await context.route("**/api/v1/extension/account", async (route) => {
    await route.fulfill({ json: { email: "a@example.com", ai: "none" } });
  });
  await panel.reload();
  await expect(panel.getByText("AI is not set up on this server")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Explain" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Make a flashcard" })).toBeVisible();
  await context.unrouteAll({ behavior: "ignoreErrors" });
});

test("the toolbar button sends the open PDF, also from behind a login", async ({ context, panelUrl }) => {
  const { url, server } = await courseSite();
  const page = await context.newPage();
  await signIn(page, "extension");
  await createSubject(page, "Operating Systems");
  const panel = await context.newPage();
  await panel.goto(panelUrl);
  await connect(context, panel);
  await expect(panel.getByText("click the MarginOwl button in the toolbar")).toBeVisible();

  // On a normal page it takes the selected text. Without one, the panel keeps what it shows.
  const course = await context.newPage();
  await course.goto(`${url}/login`);
  await course.locator("#text").selectText();
  await pressButton(context, panelUrl, course);
  await expect(panel.getByRole("blockquote")).toHaveText("Paging divides memory into frames.");
  await course.reload();
  await pressButton(context, panelUrl, course);
  await course.waitForTimeout(500);
  await expect(panel.getByRole("blockquote")).toHaveText("Paging divides memory into frames.");

  await course.goto(`${url}/files/Week%203.pdf?download=0`);
  await pressButton(context, panelUrl, course);
  await expect(panel.getByLabel("Name")).toHaveValue("Week 3.pdf");
  await panel.getByRole("button", { name: "Send to MarginOwl" }).click();
  await expect(panel.getByText("Sent. MarginOwl is reading it now")).toBeVisible();
  const href = await panel.getByRole("link", { name: "Open it in your library" }).getAttribute("href");
  await page.goto(href!);
  await expect(page.getByRole("link", { name: "Week 3.pdf" })).toBeVisible({ timeout: 30_000 });

  // The same file again, this time shown inside a page of the course.
  await course.goto(`${url}/viewer`);
  await course.waitForTimeout(1000); // the viewer of the browser has no event for being ready
  await pressButton(context, panelUrl, course);
  await expect(panel.getByLabel("Name")).toHaveValue("Week 4.pdf");
  await panel.getByRole("button", { name: "Send to MarginOwl" }).click();
  await expect(panel.getByText("You already uploaded this file as “Week 3.pdf”.")).toBeVisible();

  // A PDF from another site cannot be read there. The panel says what to do and keeps the rest.
  const otherPdf = course.waitForResponse((r) => r.url().includes("/public/Week%204.pdf"));
  await course.goto(`${url}/viewer?other`);
  expect((await otherPdf).headers()["content-type"]).toBe("application/pdf");
  await pressButton(context, panelUrl, course);
  await expect(panel.getByText("The PDF on this page comes from another site.")).toBeVisible();
  await expect(panel.getByLabel("Name")).toHaveValue("Week 4.pdf");

  await course.goto(pathToFileURL(PDF).href);
  await pressButton(context, panelUrl, course);
  await expect(panel.getByText("operating-systems.pdf is a file on this computer.")).toBeVisible();

  // The file is saved, but the server cannot start reading it.
  await course.goto(`${url}/files/Week%203.pdf`);
  await pressButton(context, panelUrl, course);
  await panel.getByLabel("Name").fill("Unit 1/2 notes");
  let sent = "";
  await context.route("**/api/v1/resources", async (route) => {
    sent = route.request().postDataBuffer()?.toString("latin1").slice(0, 2000) ?? "";
    await route.fulfill({ status: 201, json: { status: "failed", status_detail: "The file is saved, but processing could not start." } });
  });
  await panel.getByRole("button", { name: "Send to MarginOwl" }).click();
  await expect(panel.getByText("The file is saved, but processing could not start.")).toBeVisible();
  await expect(panel.getByText("Sent. MarginOwl")).toHaveCount(0);
  expect(sent).toContain('filename="Unit 1-2 notes.pdf"');
  await context.unrouteAll({ behavior: "ignoreErrors" });

  // A link that works once gives a page instead of the file.
  await course.goto(`${url}/once.pdf`);
  await pressButton(context, panelUrl, course);
  await expect(panel.getByLabel("Name")).toHaveValue("once.pdf");
  await panel.getByRole("button", { name: "Send to MarginOwl" }).click();
  await expect(panel.getByText("The site did not give the PDF again.")).toBeVisible();

  // Reading stops at the limit, however large the file is.
  await course.route("**/huge.pdf", (route) => route.fulfill({ path: PDF, contentType: "application/pdf" }));
  await course.goto(`${url}/huge.pdf`);
  await course.unroute("**/huge.pdf");
  await pressButton(context, panelUrl, course);
  await expect(panel.getByLabel("Name")).toHaveValue("huge.pdf");
  await panel.getByRole("button", { name: "Send to MarginOwl" }).click();
  await expect(panel.getByText("That file is over the 25 MB limit.")).toBeVisible();

  // A link on a page where the button or the menu was used. Another site stays closed.
  await course.goto(`${url}/login`);
  await pressButton(context, panelUrl, course);
  await choose(context, "pdf", undefined, `${url}/files/Reading%20list.pdf?download=1`);
  await expect(panel.getByLabel("Name")).toHaveValue("Reading list.pdf");
  await panel.getByRole("button", { name: "Send to MarginOwl" }).click();
  await expect(panel.getByText("You already uploaded this file as “Week 3.pdf”.")).toBeVisible();
  await choose(context, "pdf", undefined, `http://127.0.0.1:${new URL(url).port}/public/Other.pdf`);
  await expect(panel.getByLabel("Name")).toHaveValue("Other.pdf");
  await panel.getByRole("button", { name: "Send to MarginOwl" }).click();
  await expect(panel.getByText("Open it in its own tab, click the MarginOwl button")).toBeVisible();

  // Leaving the site ends the access.
  await course.goto(`${url}/files/Week%203.pdf`);
  await pressButton(context, panelUrl, course);
  await expect(panel.getByLabel("Name")).toHaveValue("Week 3.pdf");
  await course.goto("about:blank");
  await panel.getByRole("button", { name: "Send to MarginOwl" }).click();
  await expect(panel.getByText("The PDF cannot be read from here.")).toBeVisible();
  server.close();
});

test("the panel and the connect page are accessible and fit", async ({ context, panelUrl }, info) => {
  const page = await context.newPage();
  await signIn(page, "extension");
  await createSubject(page, "Operating Systems and Computer Architecture");
  const panel = await context.newPage();

  const audit = async (target: Page, name: string) => {
    for (const colorScheme of ["light", "dark"] as const) {
      await target.emulateMedia({ colorScheme, reducedMotion: "reduce" }); // colors that still fade fail the contrast check
      for (const width of [320, 400]) {
        await target.setViewportSize({ width, height: 800 });
        const overflow = await target.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect.soft(overflow, `${name} scrolls sideways at ${width}`).toBeLessThanOrEqual(0);
      }
      const { violations } = await new AxeBuilder({ page: target }).setLegacyMode().analyze();
      expect.soft(violations.map((v) => `${name} ${colorScheme}: ${v.id} ${v.nodes[0]?.html}`)).toEqual([]);
      await target.screenshot({ path: info.outputPath(`${name}-${colorScheme}.png`), fullPage: true });
    }
  };

  await panel.goto(panelUrl);
  await expect(panel.getByRole("button", { name: "Connect" })).toBeVisible();
  await audit(panel, "panel-start");
  const popup = context.waitForEvent("page");
  await panel.getByRole("button", { name: "Connect" }).click();
  const consent = await popup;
  await expect(consent.getByRole("heading", { name: "Connect the browser extension?" })).toBeVisible();
  await audit(consent, "connect");
  await consent.getByRole("button", { name: "Connect" }).click();
  await expect(panel.getByText("Select text on a page")).toBeVisible();
  await choose(context, "explain");
  await expect(panel.getByText("From general knowledge.")).toBeVisible();
  await panel.getByRole("button", { name: "Make a flashcard" }).click();
  await expect(panel.getByLabel("Question")).toBeVisible();
  await audit(panel, "panel");
  await uploadPdf(page);
  await panel.getByRole("button", { name: "Find in my documents" }).click();
  await expect(panel.getByText(/^(In your documents|Your documents only partly match this)$/)).toBeVisible();
  await panel.getByRole("button", { name: "Save passage only" }).click();
  await audit(panel, "panel-found");
  await panel.getByRole("button", { name: "Save passage", exact: true }).click();
  await expect(panel.getByText("Passage saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Saved passages" })).toBeVisible();
  await audit(page, "saved-passages");
  const { url, server } = await courseSite();
  await page.goto(`${url}/login`);
  await page.goto(`${url}/files/A%20long%20name%20for%20the%20lecture%20about%20virtual%20memory%20and%20paging.pdf`);
  await pressButton(context, panelUrl, page);
  await expect(panel.getByRole("button", { name: "Send to MarginOwl" })).toBeVisible();
  await audit(panel, "panel-pdf");
  server.close();
});
