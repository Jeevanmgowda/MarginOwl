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

test("a student says in their own words what they were thinking, and joins two wordings", async ({ page }) => {
  await signIn(page, "mixups");
  await createSubject(page, "Operating Systems");
  await uploadPdf(page);
  await page.goto("/quizzes");
  await page.getByRole("button", { name: "Make quiz" }).click();
  await answerQuiz(page, "mix-up");
  const said = async (text: string) => {
    await page.getByLabel("Why did you choose this answer?").fill(text);
    await page.getByRole("button", { name: "Find the idea" }).click();
  };
  await page.getByRole("button", { name: "I was thinking something else" }).first().click();
  await said("It was only a slip");
  await expect(page.getByText("This sounds like a slip")).toBeVisible();
  await page.getByRole("button", { name: "No, say it again" }).click();
  await said("A process that waits is always in a deadlock. I was sure.");
  await expect(page.getByText("A process that waits is always in a deadlock.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Yes, that is it" }).click();
  await expect(page.getByText("Saved. You can check this idea with new questions.")).toBeVisible();

  const result = page.url();
  await page.goto("/progress");
  await expect(page.getByText("A process that waits is always in a deadlock.")).toBeVisible();
  const mixups = page.locator('main a[href^="/progress/mixups/"]');
  // Each demo question is about its own chapter, and only ideas about one concept can be joined.
  const { concepts } = await (await page.request.get("/api/v1/learning/mastery")).json();
  for (const other of concepts.slice(1)) {
    const joined = await page.request.post(`/api/v1/learning/concepts/${other.id}/join`, { data: { into: concepts[0].id } });
    expect(joined.ok()).toBe(true);
  }
  // The same wording in two chapters is now one idea, so they are counted after that.
  await page.reload();
  await expect(mixups.first()).toBeVisible();
  const before = await mixups.count();
  expect(before).toBeGreaterThan(1);
  await mixups.first().click();
  await expect(page.getByRole("heading", { name: "Join with another mix-up" })).toBeVisible();
  const mixup = page.url();
  await page.getByRole("button", { name: "Join them" }).click();
  await expect(page).not.toHaveURL(mixup);
  await page.goto("/progress");
  await expect(mixups).toHaveCount(before - 1);
  await expect(page.getByText(/^Chosen in [2-9] questions$/).first()).toBeVisible();

  // Once every answer behind an idea is a slip, the idea goes away.
  await page.goto(result);
  const slips = page.getByRole("button", { name: "It was a slip" });
  await expect(slips.first()).toBeVisible();
  for (let left = await slips.count(); left > 0; left--) {
    await slips.first().click();
    await expect(slips).toHaveCount(left - 1);
  }
  await page.goto("/progress");
  await expect(page.getByRole("heading", { name: "What your quiz answers show" })).toBeVisible();
  await expect(mixups).toHaveCount(0);
});
