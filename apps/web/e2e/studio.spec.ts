import { expect, test } from "@playwright/test";
import { createSubject, signIn, uploadPdf } from "./helpers";

test("suggested cards wait for approval, keep their source and can be reviewed by deck", async ({ page }) => {
  await signIn(page, "studio");
  await createSubject(page, "Operating Systems");
  const document = await uploadPdf(page);
  await page.goto("/cards");
  await page.getByRole("button", { name: "New deck" }).click();
  await page.getByLabel("Name").fill("Exam");
  await page.getByRole("button", { name: "Create deck" }).click();
  await expect(page.getByRole("link", { name: /Exam/ })).toContainText("0 cards");

  await page.goBack();
  await document.click();
  await page.getByLabel("Page number").fill("85");
  await page.getByLabel("Page number").press("Enter");
  await page.getByRole("link", { name: "Suggest flashcards" }).click();
  await page.getByLabel("Part to cover").selectOption("page");
  await expect(page.getByLabel("Page", { exact: true })).toHaveValue("85");
  await page.getByLabel("Deck").selectOption("Exam");
  await page.getByRole("button", { name: "Suggest flashcards" }).click();
  await expect(page.getByText("1 new suggestion to check.")).toBeVisible();
  const suggestion = page.getByRole("article").first();
  await expect(suggestion).toContainText("Fill in the blank · Exam");
  await expect(page.getByText("99 of 100 left today")).toBeVisible();

  // Following the source marks the passage, and the suggestion is still there afterwards.
  await suggestion.getByRole("link", { name: /page 85/ }).click();
  await expect(page.locator(".pdf-page mark.target").first()).toBeInViewport();
  await page.reload();
  await page.goto("/cards");
  await expect(page.getByText("0 cards")).toBeVisible();
  await page.getByRole("link", { name: "Check 1 suggestion" }).click();
  await suggestion.getByRole("button", { name: "Add" }).click();
  await expect(page.getByText("Flashcard added")).toBeVisible();
  await expect(page.getByText("Nothing to check.")).toBeVisible();

  // Editing before approval, and discarding.
  await page.getByLabel("Part to cover").selectOption("resource");
  await page.getByRole("button", { name: "Suggest flashcards" }).click();
  await expect(page.getByText(/new suggestions to check/)).toBeVisible();
  const count = await page.getByRole("article").count();
  const multiple = page.getByRole("article").filter({ hasText: "Multiple choice" }).first();
  await multiple.getByRole("button", { name: "Edit" }).click();
  await page.getByRole("textbox", { name: "Question" }).fill("Which one is a file structure?");
  await page.getByLabel(/^Correct answer/).fill("Inode");
  await page.getByLabel(/^Wrong choices/).fill("Quantum\nInode");
  await page.getByLabel("Deck").last().selectOption("Exam");
  await page.getByRole("button", { name: "Save flashcard" }).click();
  await expect(page.getByRole("alert").getByText("All the choices must be different")).toBeVisible();
  await page.getByLabel(/^Wrong choices/).fill("Quantum\nFrame");
  await page.getByRole("button", { name: "Save flashcard" }).click();
  await expect(page.getByRole("article")).toHaveCount(count - 1);
  await page.getByRole("button", { name: "Discard" }).first().click();
  await expect(page.getByRole("article")).toHaveCount(count - 2);

  await page.goto("/cards");
  await page.getByRole("link", { name: "Review 2 from Exam" }).click();
  await expect(page.getByText("2 cards left")).toBeVisible();
  await expect(page.getByRole("img", { name: "blank" })).toBeVisible();
  await page.keyboard.press("Space");
  await expect(page.getByRole("group", { name: "Answer" }).locator("strong")).toBeVisible();
  await page.keyboard.press("3");
  await expect(page.getByText("Which one is a file structure?")).toBeVisible();
  await page.getByRole("group", { name: "Choices" }).getByRole("button", { name: "Quantum" }).click();
  await expect(page.getByText("Not this time. You chose:")).toBeVisible();
  await expect(page.getByRole("group", { name: "Answer" })).toContainText("Inode");
  await page.keyboard.press("1");
  await expect(page.getByRole("heading", { name: "2 reviews done" })).toBeVisible();

  // Deleting the deck keeps the cards.
  await page.goto("/cards");
  await page.getByRole("button", { name: "Delete deck: Exam" }).click();
  await page.getByRole("button", { name: "Delete deck", exact: true }).click();
  await expect(page.getByRole("link", { name: /^Exam/ })).toBeHidden();
  await expect(page.getByText("2 flashcards")).toBeVisible();
});
