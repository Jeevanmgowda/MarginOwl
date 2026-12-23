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
