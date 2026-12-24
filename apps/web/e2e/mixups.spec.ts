import { expect, test } from "@playwright/test";
import { answerQuiz, createSubject, quizFromDeadlockPage, signIn, uploadPdf } from "./helpers";

// A faked reply can still be on its way when a test ends, and would fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

test("a wrong idea is suspected, confirmed, checked, dismissed, and offered again a day later", async ({ page }) => {
  await signIn(page, "mixups");
  await createSubject(page, "Operating Systems");
  await uploadPdf(page);
  await quizFromDeadlockPage(page);
  await answerQuiz(page, "mix-up");

  await expect(page.getByText("You may be thinking")).toBeVisible();
  await page.getByRole("link", { name: "Check this possible mix-up" }).click();
  await expect(page.getByText("One answer can be a slip")).toBeVisible();
  await expect(page.getByRole("heading", { name: "0 of 2 checks passed" })).toBeVisible();
  const mixup = page.url();

  // The quiz must not say which idea it checks.
  await page.getByRole("button", { name: "Check with new questions" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Chapter 7 Deadlocks", exact: true })).toBeVisible();
  await expect(page.getByText("mean the same here")).toHaveCount(0);
  await answerQuiz(page, "mix-up");
  await page.goto("/progress");
  await expect(page.getByText("Repeated", { exact: true })).toBeVisible();

  await page.goto(mixup);
  await page.getByRole("button", { name: "Check with new questions" }).click();
  await answerQuiz(page, "right");
  await page.goto(mixup);
  await expect(page.getByText("Improving", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "1 of 2 checks passed" })).toBeVisible();

  await page.getByRole("button", { name: "I was not thinking this" }).click();
  await expect(page.getByText("MarginOwl will not ask you to check it")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Improving", { exact: true })).toBeVisible();

  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^Start/);
  // Pretend that a day has passed.
  await page.route("**/api/v1/learning/misconceptions", async (route) => {
    const response = await route.fetch();
    const [found] = await response.json();
    await route.fulfill({ response, json: [{ ...found, delayed_from: "2026-01-02T00:00:00Z" }] });
  });
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Check Chapter 7 Deadlocks again");
  await expect(page.getByText("mean the same here")).toHaveCount(0);
  await page.getByRole("button", { name: "Check with new questions" }).click();
  await expect(page.getByRole("radiogroup").first()).toBeVisible();
});
