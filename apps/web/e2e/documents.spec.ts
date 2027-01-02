import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createSubject, signIn, uploadPdf } from "./helpers";

const fixture = (name: string) => path.join(__dirname, "fixtures", name);

/** A picture of a printed page, taken by the browser itself. */
export async function photo(page: Page, text: string) {
  const paper = await page.context().newPage();
  await paper.setViewportSize({ width: 900, height: 1200 });
  await paper.setContent(`<body style="margin:80px;font:30px/1.6 Arial">${text}</body>`);
  const buffer = await paper.screenshot({ type: "jpeg", quality: 90 });
  await paper.close();
  return { name: `${text.slice(0, 5)}.jpg`, mimeType: "image/jpeg", buffer };
}

test("Word files and slides open in the reader and can be searched", async ({ page }) => {
  await signIn(page, "documents");
  await createSubject(page, "Operating Systems");
  await page.locator("input[type=file]").setInputFiles([fixture("lecture.docx"), fixture("slides.pptx")]);
  await expect(page.getByRole("link", { name: "slides.pptx" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/^2 pages,/)).toBeVisible();
  await page.getByRole("link", { name: "lecture.docx" }).click();
  await expect(page.locator(".textLayer")).toContainText("Paging divides physical memory");
  await page.getByRole("button", { name: "Find and marks" }).click();
  await page.getByRole("searchbox").fill("more time moving pages");
  await page.getByRole("button", { name: "Find", exact: true }).click();
  await page.getByRole("button", { name: /^Page 1/ }).click();
  await expect(page.locator(".pdf-page mark.target").first()).toBeVisible();
  await page.getByRole("link", { name: "Back to subject" }).click();
  await page.getByRole("link", { name: "slides.pptx" }).click();
  await expect(page.locator(".textLayer")).toContainText("Round robin gives every process");
  await page.getByRole("button", { name: "Find and marks" }).click();
  await page.getByRole("searchbox").fill("Four conditions");
  await page.getByRole("button", { name: "Find", exact: true }).click();
  await page.getByRole("button", { name: /^Page 2/ }).click();
  await expect(page.locator(".pdf-page mark.target").first()).toBeVisible();
});

test("photos become one document whose words can be found and marked", async ({ page }) => {
  test.skip(!(await (await page.request.get("/api/v1/config")).json()).text_recognition, "Tesseract is not installed");
  await signIn(page, "photos");
  await createSubject(page, "Operating Systems");
  const second = await photo(page, "Round robin gives every process a fixed time quantum.");
  const first = await photo(page, "Paging divides physical memory into frames of equal size.");
  await page.getByRole("button", { name: "Add photos" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Choose photos").setInputFiles([second, first, second]);
  await expect(dialog.getByText("3 pages", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Remove page 3" }).click();
  await dialog.getByRole("button", { name: "Move page 2 up" }).click();
  await dialog.getByLabel("Name").fill("Unit 3 board");
  await dialog.getByRole("button", { name: "Add to subject" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Unit 3 board" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("was recognised from pictures and can contain mistakes")).toBeVisible();
  await page.getByRole("link", { name: "Unit 3 board" }).click();
  await expect(page.locator(".textLayer")).toContainText("Paging divides");
  await page.getByRole("button", { name: "Find and marks" }).click();
  await page.getByRole("searchbox").fill("round robin");
  await page.getByRole("button", { name: "Find", exact: true }).click();
  await page.getByRole("button", { name: /^Page 2/ }).click();
  const mark = page.locator(".pdf-page mark.target").first();
  await expect(mark).toBeVisible();
  // The mark has to lie on the printed words, which start 80 of 900 from the left and 80 of 1200 from the top.
  const [word, paper] = [(await mark.boundingBox())!, (await page.locator(".pdf-page").boundingBox())!];
  expect(Math.abs((word.x - paper.x) / paper.width - 80 / 900)).toBeLessThan(0.03);
  expect(Math.abs((word.y - paper.y) / paper.height - 88 / 1200)).toBeLessThan(0.03);
});

test.describe("offline copies", () => {
  test.use({ serviceWorkers: "allow" });
  test("a saved copy is replaced when the server has a new file", async ({ page }) => {
    await signIn(page, "documents");
    await createSubject(page, "Operating Systems");
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await uploadPdf(page);
    await page.reload();
    await page.getByRole("button", { name: /Save .* for reading offline/ }).click();
    await expect(page.getByRole("button", { name: /Remove .* from this device/ })).toBeVisible({ timeout: 60_000 });
    const stored = () =>
      page.evaluate(
        () =>
          new Promise<{ id: string; text: string; version?: string }>((resolve) => {
            const open = indexedDB.open("marginowl");
            open.onsuccess = () => {
              const files = open.result.transaction("files", "readonly").objectStore("files");
              files.getAll().onsuccess = (e) => {
                const [row] = (e.target as IDBRequest<{ id: string; file: Blob; version?: string }[]>).result;
                void row!.file.text().then((text) => {
                  open.result.close();
                  resolve({ id: row!.id, text, version: row!.version });
                });
              };
            };
          }),
      );
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const open = indexedDB.open("marginowl");
          open.onsuccess = () => {
            const files = open.result.transaction("files", "readwrite").objectStore("files");
            files.getAll().onsuccess = (e) => {
              const [row] = (e.target as IDBRequest<{ id: string; file: Blob; version?: string }[]>).result;
              files.put({ ...row!, file: new Blob(["old"]), version: "old-version" });
              files.transaction.oncomplete = () => {
                open.result.close();
                resolve();
              };
            };
          };
        }),
    );
    expect(await stored()).toMatchObject({ text: "old", version: "old-version" });
    await page.route("**/api/v1/resources", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      const list = (await response.json()) as { file_version?: string; size_bytes: number }[];
      await route.fulfill({
        response,
        json: list.map((r) => ({ ...r, size_bytes: 3, file_version: "new-version" })),
      });
    });
    await page.route("**/api/v1/resources/*/file", (route) =>
      route.fulfill({ status: 200, contentType: "application/pdf", body: "NEW" }),
    );
    await page.reload();
    await expect.poll(stored, { timeout: 30_000 }).toMatchObject({ text: "NEW", version: "new-version" });
  });
});
