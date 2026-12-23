import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { createSubject, signIn, uploadPdf } from "./helpers";

async function ask(page: Page, question: string) {
  await page.getByLabel("Your question").fill(question);
  await page.getByRole("button", { name: "Ask", exact: true }).click();
}

test("says so when the document does not cover the question", async ({ page }) => {
  await signIn(page, "absent");
  await createSubject(page, "Physics");
  await (await uploadPdf(page)).click();
  await expect(page.locator(".pdf-page canvas")).toBeVisible();
  await page.keyboard.press("Control+/");
  await ask(page, "Explain photosynthesis");
  await expect(page.getByText("Not covered in your material")).toBeVisible();
  await page.getByRole("button", { name: "Search the whole subject" }).click();
  await expect(page.getByText("Not covered in your material")).toHaveCount(2);
});

test("opens and highlights a source in another document, printed by a real browser", async ({ page, context }) => {
  // Chromium embeds subset fonts and lays out columns, unlike the generated fixture.
  const printer = await context.newPage();
  await printer.setContent(`<style>body{font:16px Georgia;columns:2}h1{font-size:22px}</style>
    <h1>Chapter 3 Photosynthesis</h1><p>Photosynthesis is the process by which green plants convert light energy into
    chemical energy, storing it efficiently as glucose. It takes place in the chloroplasts.</p>
    <p>${"Leaves have stomata that control the exchange of gases with the air. ".repeat(40)}</p><p>ದ್ಯುತಿಸಂಶ್ಲೇಷಣೆ</p>`);
  const buffer = await printer.pdf({ format: "A4" });
  await printer.close();

  await signIn(page, "two");
  await createSubject(page, "Mixed notes");
  await page.locator("input[type=file]").setInputFiles({ name: "biology.pdf", mimeType: "application/pdf", buffer });
  await expect(page.getByRole("link", { name: "biology.pdf" })).toBeVisible({ timeout: 30_000 });
  await (await uploadPdf(page)).click();
  await page.getByRole("button", { name: "Ask Owl" }).click();
  await page.getByLabel("Where to search").selectOption("subject");
  await ask(page, "Explain photosynthesis");
  await page.getByRole("button", { name: /^biology\.pdf, page 1/ }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "biology.pdf" })).toBeVisible();
  await expect(page.locator(".pdf-page mark").first()).toBeInViewport();
  expect((await page.locator(".pdf-page mark").allTextContents()).join(" ")).toContain("Photosynthesis is the process");
  await page.screenshot({ path: test.info().outputPath("browser-pdf.png") });
});

test("explains selected text and makes a card from it", async ({ page }) => {
  await signIn(page, "select");
  await createSubject(page, "Operating Systems");
  await (await uploadPdf(page)).click();
  const line = page.locator(".pdf-page .textLayer span", { hasText: "paging" }).or(
    page.locator(".pdf-page .textLayer span", { hasText: "inode" }),
  );
  await line.first().click({ clickCount: 3 });
  const toolbar = page.getByRole("toolbar", { name: "Selected text" });
  await toolbar.getByRole("button", { name: "Explain" }).click();
  await expect(page.getByText(/^Selected: /)).toBeVisible();
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByRole("article", { name: "Answer", exact: true })).toContainText("From your material");
});

test("retries after a lost connection and never counts a review twice", async ({ page }) => {
  await signIn(page, "offline");
  await createSubject(page, "Biology");
  await page.goto("/cards");
  await page.getByRole("button", { name: "New flashcard" }).click();
  await page.getByRole("textbox", { name: "Question" }).fill("Powerhouse of the cell?");
  await page.getByRole("textbox", { name: /^Answer/ }).fill("Mitochondria");
  await page.getByRole("button", { name: "Save flashcard" }).click();
  await page.goto("/review");
  await page.getByRole("button", { name: "Show answer" }).click();
  // The server saves the review, but the reply never reaches the browser.
  await page.route("**/api/v1/reviews", async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await page.getByRole("button", { name: /^Good/ }).click();
  await expect(page.getByText("You appear to be offline")).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "1 review done" })).toBeVisible();
  await page.goto("/progress");
  await expect(page.getByRole("heading", { name: "1 review in the last two weeks" })).toBeVisible();
});

test("renews an expired session, and signs out fully", async ({ page, context }) => {
  await signIn(page, "session");
  await createSubject(page, "History");
  // Development sign-in has no refresh token, so the server's reply is simulated. The renewal logic is the real one.
  const cookies = await context.cookies();
  let refreshes = 0;
  await page.route("**/api/v1/auth/refresh", async (route) => {
    refreshes++;
    await context.addCookies(cookies);
    await route.fulfill({ status: 204 });
  });
  await context.clearCookies({ name: "mo_access" });
  await page.goto("/library");
  await expect(page.getByRole("main").getByRole("link", { name: /History/ })).toBeVisible();
  expect(refreshes, "parallel requests share one renewal").toBe(1);
  await page.unroute("**/api/v1/auth/refresh");
  await page.getByRole("button", { name: "Account and theme" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/signin/);
  await page.goto("/library");
  await expect(page).toHaveURL(/signin/);
});

test("rejects a file that is not a PDF with a clear message", async ({ page }) => {
  await signIn(page, "badfile");
  await createSubject(page, "Maths");
  await page.locator("input[type=file]").setInputFiles({
    name: "notes.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("not really a pdf"),
  });
  await expect(page.getByRole("main").getByRole("alert")).toContainText("notes.pdf");
});

/** Collects browser errors, and checks one screen at every supported width plus accessibility at three of them. */
async function auditor(page: Page, info: TestInfo, colorScheme: "light" | "dark") {
  await page.emulateMedia({ colorScheme });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const audit = async (name: string) => {
    for (const width of [320, 375, 390, 430, 768, 1024, 1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: width < 768 ? 780 : 900 });
      await page.waitForTimeout(120);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect.soft(overflow, `${name} scrolls sideways at ${width}`).toBeLessThanOrEqual(0);
      if (width !== 375 && width !== 768 && width !== 1280) continue;
      await page.screenshot({ path: info.outputPath(`${name}-${width}.png`) });
      const { violations } = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .exclude(".pdf-page") // the student's own document
        .analyze();
      const summary = violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
      expect.soft(summary, `${name} at ${width}`).toEqual([]);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
  };
  return { audit, errors };
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`accessible and fitting from 320 to 1920 pixels, ${theme}`, () => {
    test("sign-in, subject and reader", async ({ page }, info) => {
      const { audit, errors } = await auditor(page, info, theme);
      await page.goto("/signin");
      await expect(page.getByLabel("Email")).toBeVisible();
      await audit("signin");
      await signIn(page, "sweep");
      await createSubject(page, "Operating Systems and Computer Architecture");
      const link = await uploadPdf(page);
      await audit("subject");
      await link.click();
      await expect(page.locator(".pdf-page canvas")).toBeVisible();
      await page.getByRole("button", { name: "Ask Owl" }).click();
      await ask(page, "Explain deadlocks");
      await expect(page.getByRole("article", { name: "Answer", exact: true })).toContainText("From your material");
      await audit("reader");
      expect(errors).toEqual([]);
    });

    test("today, library, flashcards, review and progress", async ({ page }, info) => {
      const { audit, errors } = await auditor(page, info, theme);
      await signIn(page, "sweep");
      await createSubject(page, "Operating Systems and Computer Architecture");
      await page.goto("/cards");
      await page.getByRole("button", { name: "New flashcard" }).click();
      await page.getByRole("textbox", { name: "Question" }).fill("State the four conditions for deadlock.");
      await page.getByRole("textbox", { name: /^Answer/ }).fill("- Mutual exclusion\n- Hold and wait\n\n$$P(n) = 1 - e^{-n}$$");
      await page.getByRole("button", { name: "Save flashcard" }).click();
      await expect(page.getByText("1 flashcard")).toBeVisible();
      for (const name of ["today", "library", "cards", "progress", "review"]) {
        await page.goto(name === "today" ? "/" : `/${name}`);
        await expect(page.getByRole("heading", { level: 1 })).toBeAttached();
        if (name === "review") await page.getByRole("button", { name: "Show answer" }).click();
        await audit(name);
      }
      expect(errors).toEqual([]);
    });
  });
}
