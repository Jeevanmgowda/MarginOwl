import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { answerQuiz, createSubject, quizFromDeadlockPage, signIn, uploadPdf } from "./helpers";

test("the knowledge map connects prerequisites, definitions, sources and cards", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "map");
  await page.goto("/progress/map");
  await expect(page.getByRole("link", { name: "Take a quiz" })).toBeVisible();
  await page.goto("/");
  await createSubject(page, "Operating Systems");
  await uploadPdf(page);
  for (const number of [85, 2]) {
    await quizFromDeadlockPage(page, number);
    await answerQuiz(page, "right");
  }
  await page.goto("/progress");
  await page.getByRole("link", { name: "Knowledge Map" }).click();
  const graph = page.getByRole("region", { name: "Concept graph" });
  await expect(graph.getByRole("link")).toHaveCount(2);
  await graph.getByRole("link", { name: /Deadlocks/ }).click();
  await page.getByRole("button", { name: "Suggest a prerequisite" }).click();
  await expect(page.getByRole("button", { name: "Confirm prerequisite" })).toBeVisible();
  expect((await (await page.request.get("/api/v1/learning/mastery")).json()).edges).toEqual([]);
  await page.getByRole("button", { name: "Confirm prerequisite" }).click();
  await expect(page.getByRole("button", { name: /^Remove / }).first()).toBeVisible();
  await page.getByRole("button", { name: "Write a definition" }).click();
  await page.getByLabel("In your own words").fill("Processes waiting for each other.");
  await page.getByRole("button", { name: "Save definition" }).click();
  await expect(page.getByText("Processes waiting for each other.")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Processes waiting for each other.")).toBeVisible();
  await expect(page.getByRole("link", { name: /operating-systems.pdf, page 85/ })).toHaveAttribute("href", /page=85$/);
  await page.getByRole("button", { name: "Create card from page 85" }).click();
  await page.getByRole("button", { name: "Save flashcard" }).click();
  await expect(page.locator("summary").filter({ hasText: "Deadlocks" })).toBeVisible();
  await page.getByRole("link", { name: "Knowledge Map" }).click();
  await expect(graph.locator("path[marker-end]")).toHaveCount(1);
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(page.getByRole("button", { name: width === 320 ? "List" : "Graph" })).toHaveAttribute("aria-pressed", "true");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(theme === "dark");
      const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
      expect(result.violations.map(v => [v.id, v.nodes.map(n => n.failureSummary)])).toEqual([]);
    }
  }
  await page.getByLabel("Search concepts").fill("deadlock");
  await expect(page.getByText(/^Needs first:/)).toBeVisible();
  await page.getByLabel("Search concepts").fill("unrelated");
  await expect(page.getByText(/No matches/)).toBeVisible();
});
