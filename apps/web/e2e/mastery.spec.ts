import { expect, test, type Page } from "@playwright/test";
import { createSubject, signIn, uploadPdf } from "./helpers";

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
