import { expect, test, type Page } from "@playwright/test";
import { createSubject, signIn, uploadPdf } from "./helpers";

// A faked reply can still be on its way when a test ends, and would fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

const results = (page: Page) => page.getByRole("article", { name: /^Question/ });

test("a quiz hides its answers, is graded once, and turns mistakes into flashcards", async ({ page }) => {
  await signIn(page, "quiz");
  await createSubject(page, "Operating Systems");
  await uploadPdf(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Quizzes" }).click();

  // A topic the document does not cover makes no quiz and uses none of the daily ones.
  await page.getByLabel("Part to cover").selectOption("topic");
  await page.getByRole("textbox", { name: "Topic" }).fill("photosynthesis");
  await page.getByRole("button", { name: "Make quiz" }).click();
  await expect(page.getByText("no text about that")).toBeVisible();
  await expect(page.getByText("5 of 5 left today")).toBeVisible();

  await page.getByLabel("Part to cover").selectOption("resource");
  await page.getByLabel("How many at most").selectOption("5");
  const made = page.waitForResponse((r) => /\/quizzes\/[\w-]+$/.test(r.url()) && r.request().method() === "GET");
  const opened = page.waitForResponse((r) => r.url().endsWith("/draft") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Make quiz" }).click();
  for (const reply of [await made, await opened]) expect(await reply.text()).not.toMatch(/correct_option|explanation|source_page|rubric/);
  await expect(page.getByRole("radiogroup")).toHaveCount(5);
  const quizUrl = page.url();

  // One answer with the keyboard. The first save reaches the server, but its reply is lost.
  await page.getByRole("radio").first().focus();
  await page.keyboard.press("Space");
  await expect(page.getByText("1 of 5 answered")).toBeVisible();
  await page.getByRole("button", { name: "Check my answers" }).click();
  await expect(page.getByRole("heading", { name: "4 questions not answered" })).toBeVisible();
  await page.getByRole("button", { name: "Keep answering" }).click();
  await page.route("**/attempts", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await page.getByRole("button", { name: "Check my answers" }).click();
  await page.getByRole("button", { name: "Check anyway" }).click();
  await expect(page.getByText("You appear to be offline")).toBeVisible();
  await expect(page.getByRole("radio").first()).toBeChecked();
  await expect(page.getByRole("radio").first()).toBeDisabled();
  await page.unroute("**/attempts");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /of 5 correct/ })).toBeFocused();
  await expect(page.getByText(/4 not answered\.$/)).toBeVisible();
  await page.reload();
  await expect(results(page)).toHaveCount(5);

  // A mistake becomes a card that keeps its source.
  const missed = results(page).last();
  await missed.getByRole("button", { name: "Make a flashcard" }).click();
  await expect(page.getByRole("dialog")).toContainText("Source: operating-systems");
  await page.getByRole("button", { name: "Save flashcard" }).click();
  await expect(missed.getByText("Flashcard saved")).toBeVisible();
  const key: string[] = [];
  for (const article of await results(page).all()) {
    key.push(await article.locator("p", { hasText: /^Correct answer$/ }).locator("xpath=following-sibling::*[1]").innerText());
  }
  await results(page).last().getByRole("link", { name: /page \d+/ }).click();
  await expect(page.locator(".pdf-page mark.target").first()).toBeInViewport();

  await page.goto(quizUrl);
  await expect(page.getByRole("radiogroup")).toHaveCount(5);
  const groups = await page.getByRole("radiogroup").all();
  for (const [i, group] of groups.entries()) await group.getByRole("radio", { name: key[i]!.trim(), exact: true }).check();
  await page.getByRole("button", { name: "Check my answers" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "5 of 5 correct" })).toBeVisible();
  await expect(page.getByText("You had already seen these answers")).toBeVisible();

  await page.getByRole("link", { name: "Back to quizzes" }).click();
  await expect(page.getByRole("link", { name: "Last result: 5 of 5 correct" })).toBeVisible();
  await expect(page.getByText("4 of 5 left today")).toBeVisible();
  await page.getByRole("button", { name: /^Delete quiz:/ }).click();
  await page.getByRole("button", { name: "Delete quiz", exact: true }).click();
  await expect(page.getByText("Quizzes you make will be listed here.")).toBeVisible();
  await page.goto("/cards");
  await expect(page.getByText("1 flashcard", { exact: true })).toBeVisible();
});

/** Fills the form on the Quizzes page and opens the new quiz. */
async function makeQuiz(page: Page, choices: Record<string, string>) {
  await page.goto("/quizzes");
  await page.getByLabel("Part to cover").selectOption("page");
  await page.getByRole("spinbutton", { name: "Page" }).fill("85");
  for (const [label, value] of Object.entries(choices)) await page.getByLabel(label).selectOption(value);
  await page.getByRole("button", { name: "Make quiz" }).click();
}

test("answers survive a reload, and a time limit is kept by the server", async ({ page }) => {
  await signIn(page, "quiz");
  await createSubject(page, "Operating Systems");
  await uploadPdf(page);
  await makeQuiz(page, { "Time limit": "5" });
  await expect(page.getByText("1 question in 5 minutes.")).toBeVisible();
  await expect(page.getByRole("radiogroup")).toHaveCount(0);
  await page.getByRole("button", { name: "Start" }).click();
  await expect(page.getByRole("timer")).toHaveText(/^(5:00|4:5\d) left$/);
  const saved = page.waitForResponse((r) => r.url().endsWith("/draft") && r.request().method() === "PUT");
  await page.getByRole("radio").nth(1).check();
  expect((await saved).status()).toBe(204);
  await page.reload();
  await expect(page.getByRole("radio").nth(1)).toBeChecked();
  await expect(page.getByRole("timer")).toHaveText(/^4:\d\d left$/);

  // The last seconds. The answers are checked without a click.
  await page.route("**/draft", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), seconds_left: 3 } });
  });
  await page.reload();
  await expect(page.getByText("Less than a minute left.")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: /of 1 correct/ })).toBeVisible();
  await page.unroute("**/draft");
  await page.getByRole("link", { name: "Take again" }).click();
  await expect(page.getByRole("button", { name: "Start" })).toBeVisible();
  await expect(page.getByRole("timer")).toHaveCount(0);
});

test("written answers are kept when marking fails, and marked point by point", async ({ page }) => {
  await signIn(page, "quiz");
  await createSubject(page, "Operating Systems");
  await uploadPdf(page);
  await makeQuiz(page, { "Kind of answers": "written" });
  await page.getByRole("textbox").fill("It is about processes.");
  await page.route("**/mark", (route) => route.fulfill({ status: 502, json: { detail: "The AI provider is busy." } }));
  await page.getByRole("button", { name: "Finish" }).click();
  await expect(page.getByText("The AI provider is busy.")).toBeVisible();
  await expect(page.getByText("It is about processes.")).toBeVisible();
  await page.unroute("**/mark");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "1 of 2 points" })).toBeVisible();
  await expect(page.getByText("There: ")).toHaveCount(1);
  await expect(page.getByText("Missing: ")).toHaveCount(1);
  await expect(page.getByText("The marks of written answers are the opinion of an AI.")).toBeVisible();
  await page.goto("/progress");
  await expect(page.getByText("Nothing yet.")).toBeVisible();
});
