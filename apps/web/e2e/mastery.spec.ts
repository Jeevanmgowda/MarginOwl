import { expect, test, type Page } from "@playwright/test";
import { answerQuiz, createSubject, quizFromDeadlockPage, signIn, uploadPdf } from "./helpers";

async function takeWholeQuiz(page: Page) {
  await expect(page.getByRole("radiogroup").first()).toBeVisible();
  for (const group of await page.getByRole("radiogroup").all()) await group.getByRole("radio").first().check();
  await page.getByRole("button", { name: "Check my answers" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /correct$/ })).toBeVisible();
}

test("quiz answers become evidence for a concept, and retakes do not", async ({ page }, info) => {
  await signIn(page, "mastery");
  await createSubject(page, "Operating Systems");
  await uploadPdf(page);
  await page.goto("/progress");
  await expect(page.getByText("each answer counts towards the concept it tests")).toBeVisible();

  await page.getByRole("link", { name: "Take a quiz" }).click();
  await page.getByRole("button", { name: "Make quiz" }).click();
  await takeWholeQuiz(page);
  await page.getByRole("link", { name: "Take again" }).click();
  await takeWholeQuiz(page);

  await page.goto("/progress");
  const concept = page.locator("main li").filter({ has: page.locator('a[href^="/progress/concepts/"]') }).first();
  await expect(concept).toBeVisible();
  const [, right, total] = (await concept.innerText()).match(/(\d+) of (\d+) answers? right/)!;
  await concept.getByRole("link").click();
  await expect(page.getByRole("heading", { name: "Where this comes from" })).toBeVisible();

  // Every number on the page can be counted again from the answers listed under it.
  await expect(page.getByText(`${right} of ${total} answer`)).toBeVisible();
  const answers = page.locator("main li");
  await expect(answers.filter({ hasText: "· First try" })).toHaveCount(Number(total));
  await expect(answers.filter({ hasText: "Correct · First try" })).toHaveCount(Number(right));
  await expect(answers.filter({ hasText: "Seen before, not counted" })).toHaveCount(Number(total));
  await expect(page.getByText("You saw this recently")).toBeVisible();

  await page.getByRole("button", { name: "Make a quiz on this" }).click();
  await expect(page).toHaveURL(/\/quizzes\//);
  await takeWholeQuiz(page);

  // With enough different questions answered, the list shows an estimate and its range.
  await page.goto("/progress");
  await expect(page.getByText(/^\d+% to \d+%$/).first()).toBeVisible();
  await page.screenshot({ path: info.outputPath("estimates.png") });
  await page.locator('main li a[href^="/progress/concepts/"]').first().click();
  await expect(page.getByText(/^likely between \d+% and \d+%$/)).toBeVisible();
  await page.screenshot({ path: info.outputPath("estimate.png") });
});

test("concepts are put in order, renamed and joined, and today offers a check a day later", async ({ page }) => {
  await signIn(page, "concepts");
  await createSubject(page, "Operating Systems");
  await uploadPdf(page);
  for (const number of [85, 2]) {
    await quizFromDeadlockPage(page, number);
    await answerQuiz(page, "right");
  }
  await page.goto("/progress");
  await page.getByRole("link", { name: "Chapter 7 Deadlocks" }).click();

  await expect(page.getByRole("heading", { name: "What you need first" })).toBeVisible();
  const other = await page.getByLabel("Add a concept").locator("option").first().innerText();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("button", { name: `Remove ${other}` })).toBeVisible();
  await page.getByRole("link", { name: other }).click();
  await expect(page.getByText("Needed for Chapter 7 Deadlocks.")).toBeVisible();

  await page.getByRole("button", { name: "Rename" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("chapter 7 deadlocks");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByText("join the two instead.")).toBeVisible();
  await page.getByRole("textbox", { name: "Name" }).fill("Basics");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Basics" })).toBeVisible();

  // The document only knows its earlier name.
  const renamed = page.url();
  await page.getByRole("button", { name: "Make a quiz on this" }).click();
  await expect(page).toHaveURL(/\/quizzes\//);
  await page.goto(renamed);

  await page.getByRole("button", { name: "Join with another concept" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Join them" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Chapter 7 Deadlocks" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Join with another concept" })).toHaveCount(0);

  // Pretend that a day has passed.
  await page.route("**/api/v1/learning/mastery", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    expect(body.concepts).toHaveLength(1);
    body.concepts[0].delayed_from = "2026-01-02T00:00:00Z";
    await route.fulfill({ response, json: body });
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Check Chapter 7 Deadlocks again");
  await page.getByRole("button", { name: "Make a short quiz" }).click();
  await expect(page.getByRole("radiogroup").first()).toBeVisible();
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
