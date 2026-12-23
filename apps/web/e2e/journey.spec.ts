import { expect, test } from "@playwright/test";
import { createSubject, signIn, uploadPdf } from "./helpers";

test("a student goes from upload to a cited answer, a flashcard, a review and saved progress", async ({ page, isMobile }) => {
  await signIn(page, "journey");
  await createSubject(page, "Operating Systems");
  await (await uploadPdf(page)).click();

  // The reader opens on page 1 and the topic is on page 85. Nothing is selected.
  await expect(page.locator(".pdf-page canvas")).toBeVisible();
  await expect(page.getByLabel("Page number")).toHaveValue("1");
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByLabel("Page number")).toHaveValue("2");
  await page.getByRole("button", { name: "Ask Owl" }).click();
  await page.getByLabel("Your question").fill("Explain deadlocks from this PDF");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  const answer = page.getByRole("article", { name: "Answer", exact: true });
  await expect(answer).toContainText("From your material");
  await expect(answer).toContainText("A deadlock is a situation");

  // The citation opens the page and marks the passage, and the way back is offered.
  await answer.getByRole("button", { name: /^p\. 85/ }).first().click();
  await expect(page.getByLabel("Page number")).toHaveValue("85");
  await expect(page.locator(".pdf-page mark").first()).toBeInViewport();
  expect((await page.locator(".pdf-page mark").allTextContents()).join(" ")).toContain("A deadlock is a situation");
  await page.getByRole("button", { name: "Back to page 2" }).click();
  await expect(page.getByLabel("Page number")).toHaveValue("2");

  // Reading on from a source counts as reading, so that place is remembered.
  if (isMobile) await page.getByRole("button", { name: "Ask Owl" }).click();
  await answer.getByRole("button", { name: /^p\. 85/ }).first().click();
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByRole("button", { name: /Back to page/ })).toBeHidden();
  await page.reload();
  await expect(page.getByLabel("Page number")).toHaveValue("86");
  await page.getByLabel("Page number").fill("2");
  await page.getByLabel("Page number").press("Enter");
  if (!isMobile) await page.getByRole("button", { name: "Ask Owl" }).click();

  // Closing the panel kept the conversation. The card is a draft until the student saves it.
  if (isMobile) await page.getByRole("button", { name: "Ask Owl" }).click();
  await answer.getByRole("button", { name: "Make flashcard" }).click();
  await page.getByRole("textbox", { name: "Question" }).fill("What is a deadlock?");
  await page.getByRole("textbox", { name: /^Answer/ }).fill("Processes blocked forever, each waiting on another.");
  await page.getByRole("button", { name: "Save flashcard" }).click();
  await expect(page.getByText("Flashcard saved")).toBeAttached();

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Review 1 flashcard" })).toBeVisible();
  await page.getByRole("link", { name: "Start review" }).click();
  await expect(page.getByText("What is a deadlock?")).toBeVisible();
  await expect(page.getByText("Processes blocked forever")).toBeHidden();
  if (isMobile) {
    await page.getByRole("button", { name: "Show answer" }).click();
    await page.getByRole("button", { name: /^Good/ }).click();
  } else {
    await page.keyboard.press("Space");
    await expect(page.getByText("Processes blocked forever")).toBeVisible();
    await expect(page.getByRole("link", { name: /page 85/ })).toBeVisible();
    await page.keyboard.press("3");
  }
  await expect(page.getByRole("heading", { name: "1 review done" })).toBeVisible();

  await page.getByRole("link", { name: "See progress" }).click();
  await expect(page.getByRole("heading", { name: "1 review in the last two weeks" })).toBeVisible();
  await expect(page.getByText("Not enough evidence yet")).toBeVisible();

  // Everything survives a fresh page load, including the conversation and the reading position.
  await page.goto("/");
  await page.getByRole("link", { name: "Open document" }).click();
  await expect(page.getByLabel("Page number")).toHaveValue("2");
  await page.getByRole("button", { name: "Next page" }).click();
  await page.getByRole("link", { name: "Back to subject" }).click();
  await page.getByRole("link", { name: /operating-systems/ }).click();
  await expect(page.getByLabel("Page number")).toHaveValue("3");
  await page.getByRole("button", { name: "Ask Owl" }).click();
  await expect(answer).toContainText("A deadlock is a situation");
});
