import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { createSubject, PDF, signIn, uploadPdf } from "./helpers";
import { readFileSync } from "node:fs";

test.describe.configure({ timeout: 240_000 });

test.describe("Offline notebook", () => {
test.use({ serviceWorkers: "allow" });

test("notes keep revisions, backlinks, citations and a searchable offline copy", async ({ page, context }) => {
  await signIn(page, "notebook");
  await createSubject(page, "Systems");
  await uploadPdf(page);
  await page.goto("/study?tool=notes");
  await page.getByLabel("Title", { exact: true }).fill("Locks");
  await page.getByLabel("Markdown").fill("**First revision**");
  await page.getByLabel("Cite a document").selectOption({ index: 1 });
  await page.getByLabel("Page", { exact: true }).fill("85");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByText("Revision history (1)")).toBeVisible();
  await page.getByLabel("Markdown").fill("Second revision");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByText("Revision history (2)")).toBeVisible();
  await page.getByRole("link", { name: "New note" }).click();
  await page.getByLabel("Title", { exact: true }).fill("Threads");
  await page.getByLabel("Markdown").fill("Process scheduling");
  await page.getByRole("checkbox", { name: "Locks" }).check();
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByText("Revision history (1)")).toBeVisible();
  await page.goto("/study?tool=search");
  await page.getByLabel("Words to find").fill("Second revision");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("link", { name: "Locks", exact: true }).click();
  await expect(page.locator("form").getByRole("link", { name: "Threads" })).toBeVisible();
  await expect(page.getByRole("link", { name: /page 85/ })).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), {timeout: 30000}).toBe(true);
  await context.setOffline(true);
  await page.goto("/offline?notes=1");
  await page.locator("summary").filter({hasText:"Locks"}).click();
  await expect(page.getByText("Second revision")).toBeVisible();
});

});

test("teach-back, document comparison, emergency sessions and recall forecast", async ({page}) => {
  await signIn(page, "teach");
  await createSubject(page, "Systems");
  await uploadPdf(page);
  await page.locator("input[type=file]").setInputFiles({ name: "Lecture.pdf", mimeType: "application/pdf",
    buffer: Buffer.concat([readFileSync(PDF), Buffer.from("\n%lecture")]) });
  await expect(page.getByRole("link",{name:/Lecture.pdf/})).toBeVisible({timeout:60000});
  await page.goto("/study?tool=teach");
  await page.getByLabel("Topic").fill("Deadlock");
  await page.getByLabel("Your explanation").fill("Processes each hold resources.");
  await page.getByRole("button",{name:"Ask me a question"}).click();
  await page.getByLabel(/concrete example/).fill("A and B each wait for a lock held by the other.");
  await page.getByRole("button",{name:"Get feedback"}).click();
  await expect(page.getByRole("heading",{name:"accuracy"})).toBeVisible();
  await page.goto("/study?tool=compare");
  await page.getByLabel("Topic").fill("Deadlock");
  for (const input of await page.getByRole("checkbox").all()) await input.check();
  await page.getByRole("button",{name:"Compare",exact:true}).click();
  await expect(page.getByRole("heading",{name:"differences"})).toBeVisible();
  await page.goto("/study?tool=emergency");
  const tomorrow = new Date(Date.now()+86400000*2);
  await page.getByLabel("Finish by").fill(tomorrow.toISOString().slice(0,16));
  await page.getByRole("button",{name:"Schedule sessions"}).click();
  await expect(page.locator('main a[href^="/read/"]').first()).toBeVisible();
  await page.goto("/study?tool=forecast");
  await expect(page.locator("tbody tr")).toHaveCount(14);
});

test("practice exam resumes with flags, scores, and links to recovery", async ({page}) => {
  await signIn(page,"exam");
  await createSubject(page,"Systems");
  await uploadPdf(page);
  await page.goto("/study?tool=exam");
  await page.getByLabel("Syllabus topics").fill("Deadlock");
  await page.getByLabel("Exam date").fill("2029-03-01");
  await page.getByLabel("Questions",{exact:true}).fill("1");
  await page.getByRole("button",{name:"Generate exam"}).click();
  await page.getByRole("button",{name:"Start",exact:true}).click();
  await page.getByRole("button",{name:"Toggle full screen"}).click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await page.getByRole("button",{name:"Toggle full screen"}).click();
  await page.getByRole("radio").first().check();
  await page.getByRole("button",{name:"Mark for review"}).click();
  await expect(page.getByText(/Not saved yet/)).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button",{name:"Remove flag"})).toBeVisible();
  await expect(page.getByRole("radio").first()).toBeChecked();
  await page.getByRole("button",{name:"Check my answers"}).click();
  await expect(page.getByRole("heading",{name:/\/ 20 marks/})).toBeVisible();
  await expect(page.getByRole("link",{name:"Schedule revision"})).toBeVisible();
});

test("a past paper leads to a mixed exam", async ({page}) => {
  await signIn(page, "papers");
  await createSubject(page, "Systems");
  await uploadPdf(page);
  await page.locator("input[type=file]").setInputFiles({ name: "Paper 2025.pdf", mimeType: "application/pdf",
    buffer: Buffer.concat([readFileSync(PDF), Buffer.from("\n%paper")]) });
  await expect(page.getByRole("link",{name:/Paper 2025/})).toBeVisible({timeout:60000});
  await page.goto("/study?tool=papers");
  await page.locator("select[name=paper]").selectOption({ label: "Paper 2025.pdf" });
  await page.getByRole("button", { name: "Find its questions" }).click();
  await expect(page.getByRole("heading", { name: "Topics in Systems" })).toBeVisible();
  await page.locator("summary").filter({ hasText: "Paper 2025" }).click();
  await expect(page.getByRole("link", { name: "page 1", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 320, height: 780 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const result = await new AxeBuilder({page}).withTags(["wcag2a","wcag2aa","wcag21aa","wcag22aa"]).analyze();
  expect(result.violations.map(v => [v.id,v.nodes[0]?.target])).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("link", { name: /Practise this/ }).first().click();
  await expect(page.getByLabel("Syllabus topics")).not.toHaveValue("");
  await page.getByLabel("Syllabus topics").fill("Deadlock");
  await page.getByLabel("Exam date").fill("2029-03-01");
  await page.getByLabel("Question pattern").selectOption({ label: "Both" });
  await page.getByLabel("Questions", { exact: true }).fill("3");
  await page.getByLabel("Of these, written answers").fill("1");
  await page.getByRole("button", { name: "Generate exam" }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByRole("radio").first().check();
  await page.locator("form textarea").fill("Processes wait for each other.");
  await page.getByRole("button", { name: "Finish", exact: true }).click();
  const anyway = page.getByRole("button", { name: "Finish anyway" });
  await anyway.or(page.getByRole("heading", { level: 1, name: /correct/ })).first().waitFor();
  if (await anyway.isVisible()) await anyway.click();
  await expect(page.getByRole("heading", { level: 1, name: /correct, \d of \d points/ })).toBeVisible({ timeout: 30000 });
  await expect(page.getByRole("heading", { name: /\/ 20 marks/ })).toBeVisible();
});

test("study tools fit narrow screens and have accessible controls", async ({page}) => {
  await signIn(page,"study");
  await createSubject(page,"Systems");
  await uploadPdf(page);
  await page.setViewportSize({width:320,height:780});
  for (const tool of ["notes","teach","forecast","exam","emergency","search"]) {
    await page.goto("/study?tool="+tool);
    await expect(page.getByRole("main").getByRole("heading",{level:1})).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth),tool).toBeLessThanOrEqual(320);
    const result = await new AxeBuilder({page}).withTags(["wcag2a","wcag2aa","wcag21aa","wcag22aa"]).analyze();
    expect(result.violations.map(v => [v.id,v.nodes[0]?.target]),tool).toEqual([]);
  }
});
