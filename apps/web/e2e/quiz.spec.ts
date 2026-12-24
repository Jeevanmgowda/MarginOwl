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
  await page.getByRole("button", { name: "Make quiz" }).click();
  expect(await (await made).text()).not.toMatch(/correct_option|explanation|source_page/);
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
