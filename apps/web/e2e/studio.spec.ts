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

test("cards are imported after a preview, reviewed with a hint, and keep their history", async ({ page }) => {
  await signIn(page, "studio");
  await createSubject(page, "Operating Systems");
  await page.goto("/cards");
  await page.getByRole("button", { name: "Import" }).click();
  const csv = "Question;Answer;Hint\nWhat is paging?;Frames, and pages;Think of memory\nNo answer;;\n";
  await page.getByLabel("File").setInputFiles({ name: "cards.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("button", { name: "Check file" }).click();
  await expect(page.getByText("1 flashcard can be added.")).toBeVisible();
  await page.getByText("1 row left out").click();
  await expect(page.getByText("Row 3: Write an answer.")).toBeVisible();
  await page.getByRole("button", { name: "Add 1 flashcard" }).click();
  await expect(page.getByText("1 flashcard added.")).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();

  await page.goto("/review");
  await expect(page.getByText("Think of memory")).toHaveCount(0);
  await page.getByRole("button", { name: "Show hint" }).click();
  await expect(page.getByText("Think of memory")).toBeVisible();
  await page.getByRole("button", { name: "Show answer" }).click();
  await page.getByRole("button", { name: /^Easy/ }).click();
  await expect(page.getByRole("heading", { name: "1 review done" })).toBeVisible();

  await page.goto("/cards");
  await page.getByRole("button", { name: "Review history: What is paging?" }).click();
  await expect(page.getByRole("dialog").getByText("Easy with a hint")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto("/progress");
  await expect(page.getByRole("heading", { name: /flashcards? due in the next two weeks$/ })).toBeVisible();

  // The target changes with the rest of the profile, and stays.
  await page.goto("/settings");
  await page.getByText("Study details (optional)").click();
  await page.getByLabel("Flashcards to remember").selectOption("0.95");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await page.reload();
  await page.getByText("Study details (optional)").click();
  await expect(page.getByLabel("Flashcards to remember")).toHaveValue("0.95");
});
