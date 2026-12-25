import path from "node:path";
import { expect, type Page } from "@playwright/test";

export const PDF = path.join(__dirname, "fixtures", "operating-systems.pdf");

export async function signIn(page: Page, name: string) {
  await page.goto("/signin");
  await page.getByLabel("Email").fill(`${name}-${crypto.randomUUID().slice(0, 8)}@example.com`);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Skip for now" }).click();
  await expect(page.getByRole("heading", { name: "Create your first subject" })).toBeVisible();
}

export async function createSubject(page: Page, name: string) {
  await page.getByRole("main").getByRole("button", { name: "Create subject" }).click();
  await page.getByLabel("Name").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Create subject" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
}

export async function uploadPdf(page: Page) {
  await page.locator("input[type=file]").setInputFiles(PDF);
  const link = page.getByRole("link", { name: /operating-systems/ });
  await expect(link).toBeVisible({ timeout: 30_000 });
  return link;
}

/** Makes a quiz from one page and opens it. Page 85 is about deadlocks, and page 2 belongs to the first chapter. */
export async function quizFromDeadlockPage(page: Page, page_number = 85) {
  const [book] = await (await page.request.get("/api/v1/resources")).json();
  const made = await page.request.post("/api/v1/quizzes", {
    data: { resource_id: book.id, scope: "page", page_number },
  });
  await page.goto(`/quizzes/${(await made.json()).quiz.id}`);
}

/** Answers every question. The demo provider hides one word, so the right option is the one missing from the question.
 * In a first quiz the longest other word holds the wrong idea. In a follow-up it is the only other option. */
export async function answerQuiz(page: Page, pick: "right" | "mix-up") {
  await expect(page.getByRole("radiogroup").first()).toBeVisible();
  for (const group of await page.getByRole("radiogroup").all()) {
    const question = await group.locator("xpath=..").locator('[id^="q-"]').innerText();
    const words = await group.getByRole("radio").evaluateAll((all) => all.map((x) => x.getAttribute("aria-label")!));
    const wrong = words.filter((w) => question.includes(w)).sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
    const word = pick === "right" ? words.find((w) => !question.includes(w))! : wrong[0]!;
    await group.getByRole("radio", { name: word, exact: true }).check();
  }
  await page.getByRole("button", { name: "Check my answers" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /correct$/ })).toBeVisible();
}
