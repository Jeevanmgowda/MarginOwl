import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { chromium, expect, test as base, type BrowserContext, type Page } from "@playwright/test";
import { createSubject, signIn } from "./helpers";

const FOLDER = path.join(__dirname, "../../extension/dist/chrome-mv3");
const PASSAGE = "Four conditions must hold at the same time for a deadlock.";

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
async function choose(context: BrowserContext, menuItemId: "explain" | "card", selectionText = PASSAGE) {
  const worker = context.serviceWorkers().find((w) => w.url().startsWith("chrome-extension:")) ?? (await context.waitForEvent("serviceworker"));
  await worker.evaluate(
    async ([id, text]) => {
      const chrome = (globalThis as unknown as { chrome: Record<string, any> }).chrome; // eslint-disable-line @typescript-eslint/no-explicit-any
      const [window] = await chrome.windows.getAll();
      const tab = { windowId: window.id, title: "Deadlock basics", url: "https://example.com/os?week=3#top" };
      chrome.contextMenus.onClicked.dispatch({ menuItemId: id, selectionText: text, pageUrl: tab.url }, tab);
    },
    [menuItemId, selectionText] as const,
  );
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

test("the panel and the connect page are accessible and fit", async ({ context, panelUrl }, info) => {
  const page = await context.newPage();
  await signIn(page, "extension");
  await createSubject(page, "Operating Systems and Computer Architecture");
  const panel = await context.newPage();

  const audit = async (target: Page, name: string) => {
    for (const colorScheme of ["light", "dark"] as const) {
      await target.emulateMedia({ colorScheme });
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
});
