import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { createSubject, signIn, uploadPdf } from "./helpers";

test.describe.configure({ timeout: 240_000 });
test.use({ serviceWorkers: "allow" });

test("parts of a picture become cards that also work offline", async ({ page, context }) => {
  await signIn(page, "picture");
  await createSubject(page, "Biology");
  const picture = await page.screenshot();
  await page.goto("/cards");
  await page.getByRole("button", { name: "Picture cards" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("input[type=file]").setInputFiles({ name: "cell.png", mimeType: "image/png", buffer: picture });

  // One box drawn with the pointer, and one without dragging.
  const area = (await dialog.locator("[data-picture]").boundingBox())!;
  await page.mouse.move(area.x + 20, area.y + 20);
  await page.mouse.down();
  await page.mouse.move(area.x + 90, area.y + 60, { steps: 4 });
  await page.mouse.up();
  await expect(dialog.getByText("1 hidden part")).toBeVisible();
  await dialog.getByRole("button", { name: "Add a box" }).click();
  const second = dialog.getByRole("button", { name: /^Hidden part 2/ });
  const before = (await second.boundingBox())!;
  await second.press("ArrowRight");
  await second.press("Shift+ArrowDown");
  const after = (await second.boundingBox())!;
  expect(after.x).toBeGreaterThan(before.x);
  expect(after.height).toBeGreaterThan(before.height);
  await dialog.getByText("Position of part 2").click();
  await dialog.getByLabel("Left (%)").last().fill("60");
  await dialog.getByLabel("Part 1: answer").fill("Nucleus");

  await page.setViewportSize({ width: 320, height: 780 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const result = await new AxeBuilder({ page }).include("[role=dialog]").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(result.violations.map((v) => [v.id, v.nodes[0]?.target])).toEqual([]);
  await dialog.getByRole("button", { name: "Save 2 flashcards" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Hidden part 2 of 2")).toBeVisible();

  await page.goto("/review");
  await expect(page.getByAltText(/the part in question covered and 1 more covered/)).toBeVisible();
  await page.getByRole("button", { name: "Show answer" }).click();
  await expect(page.getByAltText(/the part in question uncovered/)).toBeVisible();

  const kept = () =>
    page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const open = indexedDB.open("marginowl");
          open.onsuccess = () => {
            const count = open.result.transaction("pictures").objectStore("pictures").count();
            count.onsuccess = () => {
              open.result.close();
              resolve(count.result);
            };
          };
        }),
    );
  await page.goto("/");
  await expect.poll(kept, { timeout: 30_000 }).toBe(1);
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 30_000 }).toBe(true);
  await context.setOffline(true);
  await page.goto("/review");
  await expect(page.getByAltText(/the part in question covered/)).toBeVisible();
});

test("a diagram on a page is cut out and keeps its source", async ({ page }) => {
  await signIn(page, "diagram");
  await createSubject(page, "Systems");
  await (await uploadPdf(page)).click();
  await page.waitForURL(/\/read\//);
  await page.getByRole("button", { name: "Make picture cards from this page" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Add a box" }).click();
  await dialog.getByRole("button", { name: "Use this part" }).click();
  await dialog.getByRole("button", { name: "Add a box" }).click();
  await dialog.getByRole("button", { name: "Save 1 flashcard" }).click();
  await expect(page.getByText("1 flashcard saved.")).toBeVisible();
  await page.goto("/cards");
  await expect(page.getByRole("link", { name: /operating-systems.*page 1/ })).toBeVisible();
});

test("a deck from Anki is previewed and added", async ({ page }) => {
  await signIn(page, "anki");
  await createSubject(page, "Biology");
  await page.goto("/cards");
  await page.getByRole("button", { name: "Import" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("File").setInputFiles(path.join(__dirname, "../../../services/api/tests/fixtures/anki-new.apkg"));
  await dialog.getByRole("button", { name: "Check file" }).click();
  await expect(dialog.getByText("6 flashcards can be added.")).toBeVisible();
  await expect(dialog.getByText(/start as new cards/)).toBeVisible();
  await dialog.getByRole("button", { name: "Add 6 flashcards" }).click();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText("Energy carrier").first()).toBeVisible();
});
