import { expect, test } from "@playwright/test";
import { answerQuiz, createSubject, signIn, uploadPdf } from "./helpers";

// A faked reply can still be on its way when a test ends, and would fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

test("a plan fits the day, follows quiz answers and accepts changes", async ({ page }) => {
  await signIn(page, "plan");
  await createSubject(page, "Operating Systems");
  await uploadPdf(page);
  await page.goto("/");
  await page.getByRole("link", { name: "Make a study plan" }).click();
  await page.getByLabel("Minutes a day").fill("20");
  await page.getByRole("button", { name: "Make my plan" }).click();
  await expect(page.getByRole("heading", { name: "Today: About 20 of 20 minutes planned" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 3 })).toHaveCount(6);

  // Today recommends the same task as the plan.
  const first = await page.getByRole("heading", { level: 3 }).first().innerText();
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(first);
  await page.getByRole("button", { name: "Make a quiz" }).click();
  await expect(page.getByRole("radiogroup").first()).toBeVisible();

  // A quiz that was left is offered again, and finishing it uses up time.
  await page.goto("/plan");
  await page.getByRole("link", { name: "Take the quiz" }).click();
  await answerQuiz(page, "right");
  await page.goto("/plan");
  await expect(page.getByText(/^You have studied for about \d+ minutes today\.$/)).toBeVisible();
  const today = page.locator("section").filter({ has: page.getByRole("heading", { name: /^Today:/ }) });
  await expect(today.getByRole("heading", { level: 3 })).toHaveCount(1);
  await expect(today.getByRole("heading", { level: 3, name: first })).toHaveCount(0);

  await page.getByRole("button", { name: "Change Chapter 7 Deadlocks" }).click();
  await page.getByLabel("Importance").selectOption("skip");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: "Left out by you" })).toBeVisible();
  await page.getByText("Show 1 topic").click();
  await page.getByRole("button", { name: "Change Chapter 7 Deadlocks" }).click();
  await page.getByLabel("Importance").selectOption("high");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("You marked it as important.")).toBeVisible();

  await page.getByRole("button", { name: /^Change time on/ }).first().click();
  await page.getByLabel("Minutes").fill("0");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: "Today: Day off" })).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Today is a day off" })).toBeVisible();

  // The same weekday next week is 7 days on, which the plan also shows.
  await page.goto("/plan");
  await page.getByRole("button", { name: /^Change time on/ }).first().click();
  await page.getByLabel("Minutes").fill("45");
  await page.getByLabel("Use this for").selectOption("week");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: /^Today: About \d+ of 45 minutes planned$/ })).toBeVisible();
  const { days } = await (await page.request.get("/api/v1/plan?tz=UTC")).json();
  expect(days.filter((d: { usual: number }) => d.usual === 45)).toHaveLength(days.length > 7 ? 2 : 1);
  await page.getByRole("button", { name: /^Change time on/ }).first().click();
  await page.getByRole("button", { name: /^Use 20 every/ }).click();
  await expect(page.getByRole("heading", { name: /^Today: About \d+ of 20 minutes planned$/ })).toBeVisible();
});

test("without AI a chapter is read, marked as done, and can be brought back", async ({ page }) => {
  await signIn(page, "plan");
  await createSubject(page, "Operating Systems");
  await uploadPdf(page);
  // The test server has the demo provider, so the task is turned into what a server without AI sends.
  await page.route("**/api/v1/plan?*", async (route) => {
    const response = await route.fetch();
    const plan = await response.json();
    for (const day of plan.days) for (const task of day.tasks) task.kind = "read";
    await route.fulfill({ response, json: plan });
  });
  await page.goto("/plan");
  await page.getByLabel("Minutes a day").fill("60");
  await page.getByRole("button", { name: "Make my plan" }).click();
  await expect(page.getByRole("link", { name: /^Open page/ })).toBeVisible();
  await page.getByRole("button", { name: "Mark as done" }).click();
  await expect(page.getByText("It comes back in a week.")).toBeVisible();
  await expect(page.getByText("You have studied for about 25 minutes today.")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("You have studied for about")).toHaveCount(0);
});
