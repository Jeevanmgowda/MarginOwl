import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { answerQuiz, quizFromDeadlockPage, createSubject, signIn, uploadPdf } from "./helpers";

// A faked reply can still be on its way when a test ends, and would fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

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

/** Selects words on the current page the way a drag would, also across lines. */
async function selectText(page: Page, words: string) {
  await page.locator(".pdf-page .textLayer").evaluate((layer, words) => {
    const letters: [Node, number][] = [];
    let text = "";
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      Array.from(node.textContent!).forEach((char, i) => {
        if (!char.trim()) return;
        letters.push([node, i]);
        text += char;
      });
    }
    const target = words.replace(/\s/g, "");
    const at = text.indexOf(target);
    if (at < 0) throw new Error(`"${words}" is not on the page`);
    const [first, start] = letters[at]!;
    const [last, end] = letters[at + target.length - 1]!;
    document.getSelection()!.setBaseAndExtent(first, start, last, end + 1);
  }, words);
}

const marked = (page: Page, kind: "saved" | "target") => async () =>
  (await page.locator(`.pdf-page mark.${kind}`).allTextContents()).join("").replace(/\s/g, "");

test("finds words, and keeps highlights and bookmarks on the right spot", async ({ page }) => {
  await signIn(page, "marks");
  await createSubject(page, "Operating Systems");
  await (await uploadPdf(page)).click();
  await expect(page.locator(".pdf-page canvas")).toBeVisible();

  // Ctrl+F searches the whole document. Opening a result does not lose the reading position.
  await page.keyboard.press("Control+f");
  await page.getByRole("searchbox").fill("processes");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: /^Page 85/ }).click();
  await expect(page.locator(".pdf-page mark.target").first()).toBeInViewport();
  expect((await page.locator(".pdf-page mark.target").allTextContents()).map((t) => t.toLowerCase())).toEqual(["processes"]);

  // "process" appears several times on this page. Only the selected copy is marked, also after a reload.
  await selectText(page, "some other process");
  await page.getByRole("button", { name: "Highlight", exact: true }).click();
  await expect.poll(marked(page, "saved")).toBe("someotherprocess");
  // Bookmarking while text is selected must not lose the selection.
  await selectText(page, "process is holding");
  await page.getByRole("button", { name: "Bookmark this page" }).press("Enter");
  await expect(page.getByRole("button", { name: "Remove bookmark" })).toBeVisible();
  await page.getByRole("button", { name: "Highlight", exact: true }).click();
  await expect.poll(marked(page, "saved")).toBe("processisholdingsomeotherprocess");
  await page.reload();
  await expect(page.getByLabel("Page number")).toHaveValue("1");

  await page.getByRole("button", { name: "Find and marks" }).click();
  await page.getByRole("button", { name: "Page 85", exact: true }).click();
  await expect(page.getByLabel("Page number")).toHaveValue("85");
  await expect.poll(marked(page, "saved")).toBe("processisholdingsomeotherprocess");
  await page.getByRole("button", { name: "Find and marks" }).click();
  await page.getByRole("button", { name: /^Delete highlight on page 85: process is/ }).click();
  await expect(page.getByRole("button", { name: /^Delete highlight/ })).toHaveCount(1);
  await page.getByRole("button", { name: /^Page 85 ?some other process/ }).click();
  await expect.poll(marked(page, "target")).toBe("someotherprocess");

  await page.getByRole("button", { name: "Find and marks" }).click();
  await page.getByRole("searchbox").fill("photosynthesis");
  await page.keyboard.press("Enter");
  await expect(page.getByText("No page contains “photosynthesis”")).toBeVisible();
  await page.getByRole("searchbox").clear();
  await expect(page.getByText("No page contains")).toBeHidden();
});

test("selects with a real mouse, also when the drag ends on blank paper or outside the page", async ({ page }) => {
  await signIn(page, "drag");
  await createSubject(page, "Operating Systems");
  await (await uploadPdf(page)).click();
  const lines = page.locator(".pdf-page .textLayer span", { hasText: /\S/ });
  const box = async (text: string) => {
    const line = lines.filter({ hasText: text }).first();
    await expect(line).toBeVisible();
    let rect: { x: number; y: number; width: number; height: number } | null = null;
    await expect.poll(async () => (rect = await line.boundingBox())).not.toBeNull();
    return rect!;
  };
  const first = await box("An inode");
  const last = await box("This is note");
  const y = last.y + last.height / 2;
  const drag = async (from: [number, number], to: [number, number]) => {
    await page.evaluate(() => document.getSelection()!.removeAllRanges()); // pressing on selected text would move it
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 12 });
    await page.mouse.up();
  };
  const selected = () => page.evaluate(() => document.getSelection()!.toString().replace(/\s+/g, " ").trim());

  await drag([last.x + 2, y], [last.x + 300, y + 150]);
  await expect.poll(selected).toBe("This is note 1 about file systems.");
  await drag([last.x + last.width - 1, y], [last.x + 300, first.y - 12]);
  await expect.poll(selected).toMatch(/^An inode .* about file systems\.?$/);

  // Not from the middle of the line: Edge ignores a press at some points of stretched text, see steadySelection.
  await drag([first.x + 50, first.y + first.height / 2], [last.x + 150, y]);
  await page.getByRole("button", { name: "Highlight", exact: true }).click();
  await expect.poll(marked(page, "saved")).toMatch(/pointers\.?Thisis/);

  // Released on the title above the page. Nothing but the document's own text may reach Owl or a highlight.
  await drag([last.x + 60, y], [last.x + 60, 24]);
  await page.getByRole("button", { name: "Explain", exact: true }).click();
  await expect(page.getByText(/^Selected: /)).toHaveText(/^Selected: Chapter 1 File systems An inode/);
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

test("keeps a review after a lost connection and never counts it twice", async ({ page }) => {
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
  await page.getByRole("button", { name: "Account and settings" }).click();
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
    test.describe.configure({ timeout: 240_000 }); // many screens at nine widths each
    test("sign-in, subject and reader", async ({ page }, info) => {
      const { audit, errors } = await auditor(page, info, theme);
      await page.goto("/signin");
      await expect(page.getByLabel("Email")).toBeVisible();
      await audit("signin");
      await page.goto("/reset?token_hash=abc");
      await expect(page.getByLabel("New password")).toBeVisible();
      await audit("reset");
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
      await page.getByRole("button", { name: "Close Owl" }).click();
      await page.getByRole("button", { name: "Bookmark this page" }).click();
      // Closing the panel resizes the page, which redraws its text a moment later.
      await expect(async () => {
        await selectText(page, "note 1");
        await page.getByRole("button", { name: "Highlight", exact: true }).click({ timeout: 2000 });
      }).toPass();
      await page.getByRole("button", { name: "Find and marks" }).click();
      await page.getByRole("searchbox").fill("paging");
      await page.getByRole("button", { name: "Find", exact: true }).click();
      await expect(page.getByText(/^Found on/)).toBeVisible();
      await expect(page.getByRole("heading", { name: "Highlights" })).toBeVisible();
      await audit("find");
      expect(errors).toEqual([]);
    });

    test("today, library, flashcards, review and progress", async ({ page }, info) => {
      const { audit, errors } = await auditor(page, info, theme);
      await signIn(page, "sweep");
      await createSubject(page, "Operating Systems and Computer Architecture");
      await page.goto("/welcome");
      await page.getByText("Study details (optional)").click();
      await audit("welcome");
      await page.getByRole("button", { name: "Continue" }).click();
      await expect(page.getByRole("heading", { name: "Where do you want to start?" })).toBeVisible();
      await audit("welcome-start");
      await page.goto("/cards");
      await page.getByRole("button", { name: "New flashcard" }).click();
      await page.getByRole("textbox", { name: "Question" }).fill("State the four conditions for deadlock.");
      await page.getByRole("textbox", { name: /^Answer/ }).fill("- Mutual exclusion\n- Hold and wait\n\n$$P(n) = 1 - e^{-n}$$");
      await page.getByRole("button", { name: "Save flashcard" }).click();
      await expect(page.getByText("1 flashcard")).toBeVisible();
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1, name: "Review 1 flashcard" })).toBeVisible();
      await expect(page.getByRole("status").first()).toBeAttached();
      await page.context().setOffline(true);
      await expect(page.getByText("You are offline.")).toBeVisible();
      await audit("offline");
      await page.context().setOffline(false);
      for (const name of ["today", "library", "cards", "progress", "settings", "review"]) {
        await page.goto(name === "today" ? "/" : `/${name}`);
        await expect(page.getByRole("heading", { level: 1 })).toBeAttached();
        if (name === "review") await page.getByRole("button", { name: "Show answer" }).click();
        if (name === "settings") await page.getByText("Study details (optional)").click();
        await audit(name);
      }
      expect(errors.filter((e) => !e.includes("ERR_INTERNET_DISCONNECTED"))).toEqual([]);
    });

    test("adding photos of pages", async ({ page }, info) => {
      const { audit, errors } = await auditor(page, info, theme);
      await signIn(page, "sweep");
      await createSubject(page, "Operating Systems and Computer Architecture");
      // Shown on every server, whether or not it can recognise text.
      await page.route("**/api/v1/config", async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), text_recognition: true } });
      });
      await page.route(/\/api\/v1\/resources$/, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        const more = { status: "partial", waiting_pages: 40, can_retry: true, status_detail: "40 of 100 pages still have to be recognised. Up to 30 are read a day." };
        await route.fulfill({ response, json: (await response.json()).map((r: object) => ({ ...r, ...more })) });
      });
      await uploadPdf(page);
      await page.reload();
      await expect(page.getByRole("button", { name: "Read more pages" })).toBeVisible();
      await audit("subject-scan");
      await page.getByRole("button", { name: "Add photos" }).click();
      const buffer = await page.screenshot();
      await page.getByLabel("Choose photos").setInputFiles([1, 2].map((n) => ({ name: `${n}.png`, mimeType: "image/png", buffer })));
      await expect(page.getByRole("dialog").getByText("2 pages", { exact: true })).toBeVisible();
      await audit("photos");
      expect(errors).toEqual([]);
    });

    test("decks, card editor, suggestions and multiple choice", async ({ page }, info) => {
      const { audit, errors } = await auditor(page, info, theme);
      await signIn(page, "sweep");
      await createSubject(page, "Operating Systems and Computer Architecture");
      await uploadPdf(page);
      await page.goto("/cards");
      await page.getByRole("button", { name: "New deck" }).click();
      await page.getByLabel("Name").fill("Unit 3 deadlocks and memory management for the final examination");
      await page.getByRole("button", { name: "Create deck" }).click();
      await expect(page.getByRole("link", { name: /Unit 3/ })).toBeVisible();
      await page.getByRole("button", { name: "New flashcard" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel(/^Deck/).selectOption({ index: 1 });
      await dialog.getByLabel(/^Type/).selectOption("multiple_choice");
      await dialog.getByRole("textbox", { name: "Question" }).fill("Which formula gives the effective access time of a paged memory?");
      await dialog.getByLabel(/^Correct answer/).fill("$EAT = h(t + m) + (1 - h)(t + 2m)$");
      await dialog.getByLabel(/^Wrong choices/).fill("$EAT = m$\nThe page fault rate multiplied by the disk latency only");
      await audit("card-editor");
      await dialog.getByRole("button", { name: "Save flashcard" }).click();
      await expect(page.getByRole("link", { name: /^Review 1 from/ })).toBeVisible();
      await audit("decks");
      await page.getByRole("button", { name: "Import" }).click();
      const csv = "Which necessary condition for a deadlock is the easiest to prevent in practice?,Circular wait\nNo answer,\n";
      await page.getByLabel("File").setInputFiles({ name: "cards.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
      await audit("import");
      await page.getByRole("button", { name: "Check file" }).click();
      await page.getByText("1 row left out").click();
      await audit("import-preview");
      await page.getByRole("button", { name: "Add 1 flashcard" }).click();
      await page.getByRole("button", { name: "Done" }).click();
      await page.getByRole("button", { name: /^Review history/ }).first().click();
      await expect(page.getByText("You have not reviewed this flashcard yet.")).toBeVisible();
      await audit("history");
      await page.goto("/cards/suggest");
      await page.getByRole("button", { name: "Suggest flashcards" }).click();
      await expect(page.getByText(/new suggestions to check/)).toBeVisible();
      await audit("suggest");
      await page.goto("/review");
      await expect(page.getByRole("group", { name: "Choices" })).toBeVisible();
      await audit("choices");
      expect(errors).toEqual([]);
    });

    test("quizzes, questions and results", async ({ page }, info) => {
      const { audit, errors } = await auditor(page, info, theme);
      await signIn(page, "sweep");
      await createSubject(page, "Operating Systems and Computer Architecture");
      await uploadPdf(page);
      // The demo provider writes no maths, so one question gets some on its way to the screen.
      await page.route(/\/api\/v1\/quizzes\/[\w-]+\/draft$/, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        body.questions[0].options[0] = "$EAT = h(t + m) + (1 - h)(t + 2m) + \\frac{a + b + c}{d}$";
        await route.fulfill({ response, json: body });
      });
      await page.goto("/quizzes");
      await page.getByRole("button", { name: "Make quiz" }).click();
      await expect(page.getByRole("radiogroup").first()).toBeVisible();
      await page.getByRole("radio").nth(1).check();
      await audit("quiz");
      await page.getByRole("button", { name: "Check my answers" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await audit("quiz-unanswered");
      await page.getByRole("button", { name: "Check anyway" }).click();
      await expect(page.getByRole("heading", { level: 1, name: /correct$/ })).toBeFocused();
      await audit("results");
      // An estimate with later checks needs a day to pass, so one is written into the replies here.
      const checked = { answered: 9, correct: 6, delayed_answered: 4, delayed_correct: 3, estimate: 0.636, low: 0.45, high: 0.81, delayed_from: "2026-01-02T00:00:00Z" };
      await page.route(/\/api\/v1\/learning\/(mastery|concepts)/, async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        Object.assign(body.concept ?? body.concepts[0], checked);
        await route.fulfill({ response, json: body });
      });
      await page.goto("/progress");
      await expect(page.getByText("What your quiz answers show")).toBeVisible();
      await audit("concepts");
      await page.locator('main a[href^="/progress/concepts/"]').first().click();
      await expect(page.getByRole("heading", { name: "Where this comes from" })).toBeVisible();
      await expect(page.getByText("3 of 4 answers right.")).toBeVisible();
      await audit("concept");
      await page.getByRole("button", { name: "Rename" }).click();
      await audit("concept-rename");
      await page.keyboard.press("Escape");
      await page.goto("/quizzes");
      await expect(page.getByRole("link", { name: /^Last result/ })).toBeVisible();
      await audit("quizzes");
      expect(errors).toEqual([]);
    });

    test("timed and written quizzes", async ({ page }, info) => {
      const { audit, errors } = await auditor(page, info, theme);
      await signIn(page, "sweep");
      await createSubject(page, "Operating Systems and Computer Architecture");
      await uploadPdf(page);
      const [book] = await (await page.request.get("/api/v1/resources")).json();
      const made = await page.request.post("/api/v1/quizzes", {
        data: { resource_id: book.id, scope: "page", page_number: 85, kind: "written", count: 2, time_limit: 10 },
      });
      await page.goto(`/quizzes/${(await made.json()).quiz.id}`);
      await audit("quiz-start");
      await page.getByRole("button", { name: "Start" }).click();
      await page.getByRole("textbox").fill("It is about processes.");
      await audit("quiz-written");
      await page.getByRole("button", { name: "Finish" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "1 of 2 points" })).toBeVisible();
      await page.getByText("Show a good answer").click();
      await audit("results-written");
      expect(errors).toEqual([]);
    });

    test("study plan", async ({ page }, info) => {
      const { audit, errors } = await auditor(page, info, theme);
      await signIn(page, "sweep");
      await createSubject(page, "Operating Systems and Computer Architecture");
      await uploadPdf(page);
      await page.goto("/plan");
      await expect(page.getByLabel("Minutes a day")).toBeVisible();
      await audit("plan-start");
      const [subject] = await (await page.request.get("/api/v1/subjects")).json();
      const exam = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
      await page.request.put(`/api/v1/subjects/${subject.id}`, { data: { name: subject.name, exam_date: exam } });
      await page.request.post("/api/v1/cards", { data: { subject_id: subject.id, front: "Q", back: "A" } });
      await page.getByLabel("Minutes a day").fill("10");
      await page.getByRole("button", { name: "Make my plan" }).click();
      await expect(page.getByRole("heading", { name: "Will not fit before the exam" })).toBeVisible();
      await audit("plan");
      await page.getByText(/^Show \d topics?$/).first().click();
      await audit("plan-left-out");
      await page.getByRole("button", { name: /^Change Chapter/ }).first().click();
      await audit("plan-topic");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: /^Change time on/ }).first().click();
      await audit("plan-day");
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1, name: "Review 1 flashcard" })).toBeVisible();
      await audit("plan-today");
      expect(errors).toEqual([]);
    });

    test("mix-ups", async ({ page }, info) => {
      const { audit, errors } = await auditor(page, info, theme);
      await signIn(page, "sweep");
      await createSubject(page, "Operating Systems and Computer Architecture");
      await uploadPdf(page);
      await quizFromDeadlockPage(page);
      await answerQuiz(page, "mix-up");
      await audit("mixup-result");
      await page.getByRole("button", { name: "I was thinking something else" }).first().click();
      await page.getByLabel("Why did you choose this answer?").fill("A process that waits is always in a deadlock.");
      await audit("reason-form");
      await page.getByRole("button", { name: "Find the idea" }).click();
      await expect(page.getByRole("button", { name: "Yes, that is it" })).toBeVisible();
      await page.getByRole("button", { name: "Yes, that is it" }).scrollIntoViewIfNeeded();
      await audit("reason-found");
      // Real ideas are longer than the demo's. The later date shows the state in which a check is due.
      const due = {
        belief: "A system in an unsafe state is already deadlocked, so every process in it has stopped and must be ended",
        delayed_from: "2026-01-02T00:00:00Z",
      };
      await page.route(/\/api\/v1\/learning\/misconceptions/, async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        Object.assign(body.misconception ?? body[0], due);
        await route.fulfill({ response, json: body });
      });
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Check Chapter 7 Deadlocks again");
      await audit("mixup-today");
      await page.goto("/progress");
      await page.getByRole("heading", { name: "Ideas worth checking" }).scrollIntoViewIfNeeded();
      await audit("mixup-list");
      await page.locator('main a[href^="/progress/mixups/"]').click();
      await page.getByText("Show them.").click();
      await expect(page.getByRole("article")).toBeVisible();
      await audit("mixup");
      expect(errors).toEqual([]);
    });
  });
}

test("a long list of flashcards is shown in parts", async ({ page }) => {
  await signIn(page, "many");
  await createSubject(page, "Physics");
  await page.goto("/cards");
  await page.getByRole("button", { name: "Import" }).click();
  const rows = Array.from({ length: 101 }, (_, i) => `Question ${i},Answer ${i}`).join("\n");
  await page.getByLabel("File").setInputFiles({ name: "cards.csv", mimeType: "text/csv", buffer: Buffer.from(rows) });
  await page.getByRole("button", { name: "Check file" }).click();
  await page.getByRole("button", { name: "Add 101 flashcards" }).click();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText("101 flashcards", { exact: true })).toBeVisible();
  const edits = page.getByRole("button", { name: /^Edit: / });
  await expect(edits).toHaveCount(100);
  await page.getByRole("button", { name: "Show 1 more of 101" }).click();
  await expect(edits).toHaveCount(101);
});

test("every page has its own name, which is read aloud after a move", async ({ page }) => {
  await signIn(page, "titles");
  await createSubject(page, "Physics");
  await page.goto("/library");
  await expect(page).toHaveTitle("Library · MarginOwl");
  for (const name of ["Flashcards", "Physics", "Today"]) {
    await page.getByRole("link", { name, exact: true }).first().click();
    await expect(page).toHaveTitle(`${name} · MarginOwl`);
    await expect(page.locator("next-route-announcer").getByRole("alert")).toHaveText(`${name} · MarginOwl`);
  }
  await page.reload();
  await page.waitForLoadState("networkidle"); // Next.js used to put its own title back here
  await expect(page).toHaveTitle("Today · MarginOwl");
});
