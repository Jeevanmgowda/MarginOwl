import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { answerQuiz, createSubject, quizFromDeadlockPage, signIn, uploadPdf } from "./helpers";

test.describe.configure({ timeout: 240_000 });

async function checkPhone(page: Page, name: string) {
  await page.setViewportSize({ width: 320, height: 780 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(320);
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(result.violations.map((v) => [v.id, v.nodes[0]?.target]), name).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 800 });
}

test("reading in a focus session is measured and shows in the week", async ({ page }) => {
  await signIn(page, "week");
  await createSubject(page, "Systems");
  await uploadPdf(page);
  await page.goto("/study?tool=focus");
  await checkPhone(page, "focus");
  await page.getByRole("button", { name: "Start" }).click();
  await expect(page.getByRole("timer")).toHaveText(/Focus: 24:\d\d left/);
  await expect(page.getByRole("button", { name: "Ask Owl" })).toHaveCount(0);
  const counted = page.waitForResponse((r) => r.url().endsWith("/reading"));
  await page.waitForTimeout(4500); // less than three seconds on a page are not counted
  await page.getByRole("button", { name: "Next page" }).click();
  expect((await counted).status()).toBe(204);
  await page.getByRole("button", { name: "End session" }).click();
  await expect(page.getByRole("button", { name: "Ask Owl" })).toBeVisible();

  await quizFromDeadlockPage(page);
  await answerQuiz(page, "mix-up");
  await page.goto("/progress");
  await page.getByRole("link", { name: "Weekly replay" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "This week" })).toBeVisible();
  await expect(page.getByRole("row", { name: /Right on the first try 0 of 1/ })).toBeVisible();
  await expect(page.getByText(/^1 page · under a minute$/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Questions you missed" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Mix-ups to check" })).toBeVisible();
  await checkPhone(page, "week");
  await page.getByRole("link", { name: "Week before" }).click();
  await expect(page.getByText("Nothing was recorded in this week.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Week after" })).toBeVisible();
});

test("a derivation is drawn, gets a hint and becomes a card", async ({ page }) => {
  await signIn(page, "formula");
  await createSubject(page, "Systems");
  await uploadPdf(page);
  await page.goto("/study?tool=formula");
  await page.getByLabel("What you want to derive").fill("Deadlock");
  await page.getByLabel("Your steps").fill("E = ");
  await page.getByRole("button", { name: "Fraction" }).click();
  await expect(page.getByLabel("Your steps")).toHaveValue("E = \\frac{a}{b}");
  await expect(page.getByRole("region", { name: "Preview" }).locator(".katex").first()).toBeVisible();
  await page.getByRole("button", { name: "Check and give a hint" }).click();
  await expect(page.getByRole("heading", { name: "Hint for the next step" })).toBeVisible();
  await checkPhone(page, "formula");
  await page.getByRole("button", { name: "Save as flashcard" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Save flashcard" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
});

test("dictation asks first, and answers are read by a voice on this device", async ({ page }) => {
  // Browsers under test have no microphone and no voices, so both are imitated.
  await page.addInitScript(() => {
    class Fake extends EventTarget {
      onresult?: (e: unknown) => void;
      onend?: () => void;
      start() {
        setTimeout(() => this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: "explain deadlocks " }], { isFinal: true })] }), 50);
      }
      stop() {
        this.onend?.();
      }
      abort() {}
    }
    Object.assign(window, { SpeechRecognition: Fake, webkitSpeechRecognition: Fake, spoken: [] as string[] });
    const voices = [
      { lang: "en-GB", localService: false, voiceURI: "remote" },
      { lang: "en-US", localService: true, voiceURI: "local" },
    ];
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      value: class {
        constructor(public text: string) {}
      },
    });
    Object.defineProperty(window, "speechSynthesis", {
      value: Object.assign(new EventTarget(), {
        getVoices: () => voices.map((v) => ({ ...v })),
        cancel: () => {},
        speak: (u: { text: string; voice: { voiceURI: string } }) => (window as unknown as { spoken: string[] }).spoken.push(`${u.voice.voiceURI}: ${u.text}`),
      }),
    });
  });
  await signIn(page, "voice");
  await createSubject(page, "Systems");
  await (await uploadPdf(page)).click();
  await page.getByRole("button", { name: "Ask Owl" }).click();
  await page.getByRole("button", { name: "Dictate" }).click();
  await expect(page.getByRole("dialog", { name: "Use dictation?" })).toBeVisible();
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page.getByLabel("Your question")).toHaveValue("");
  await page.getByRole("button", { name: "Dictate" }).click();
  await page.getByRole("button", { name: "Use dictation" }).click();
  await expect(page.getByLabel("Your question")).toHaveValue("explain deadlocks");
  await page.getByRole("button", { name: "Stop dictation" }).click();
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await page.getByRole("button", { name: "Read aloud" }).click();
  await expect(page.getByRole("button", { name: "Stop reading" })).toBeVisible();
  const spoken = await page.evaluate(() => (window as unknown as { spoken: string[] }).spoken);
  expect(spoken[0]).toBe("local: Demo answer.");
  expect(spoken.join(" ")).not.toMatch(/\[P\d|\*/);
  await checkPhone(page, "voice");
});

test("a reminder appears when its time comes", async ({ page }) => {
  await page.clock.install({ time: new Date(2027, 0, 5, 17, 0) });
  await signIn(page, "reminder");
  await page.goto("/settings");
  await page.getByLabel("Remind me at").fill("17:30");
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText(/^Saved\./)).toBeVisible();
  await expect(page.getByText("Time to study.")).toHaveCount(0);
  await page.clock.fastForward("31:00");
  await expect(page.getByText("Time to study.")).toBeVisible();
  await page.getByRole("button", { name: "Dismiss" }).click();
  await expect(page.getByText("Time to study.")).toHaveCount(0);
  await page.getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByText("The reminder is off.")).toBeVisible();
});

test("an admin sees amounts and can block AI for a student", async ({ page, browser }) => {
  const student = await browser.newContext({ baseURL: "http://localhost:3000" });
  const theirs = await student.newPage();
  await signIn(theirs, "blocked");
  const { email } = await (await theirs.request.get("/api/v1/me")).json();
  await createSubject(theirs, "Systems");
  await uploadPdf(theirs);
  const [book] = await (await theirs.request.get("/api/v1/resources")).json();
  const ask = () => theirs.request.post("/api/v1/tutor/explain", { data: { resource_id: book.id, question: "Explain deadlocks" } });
  expect((await ask()).status()).toBe(200);
  await theirs.goto("/admin");
  await expect(theirs.getByText("There is nothing here.")).toBeVisible();

  await page.goto("/signin");
  await page.getByLabel("Email").fill("admin@example.com");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => url.pathname !== "/signin");
  await page.goto("/admin");
  await expect(page.getByRole("heading", { level: 1, name: "Usage" })).toBeVisible();
  await checkPhone(page, "admin");
  await page.getByLabel("Find by email").fill(email);
  await page.getByRole("button", { name: "Find", exact: true }).click();
  await expect(page.getByText(/^1 match for/)).toBeVisible();
  await page.getByRole("button", { name: `Block AI for ${email}` }).click();
  await expect(page.getByRole("button", { name: `Allow AI for ${email}` })).toBeVisible();
  expect((await ask()).status()).toBe(403);
  await student.close();
});

test("a script that gets into a page does not run", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const response = await page.goto("/signin");
  const policy = response!.headers()["content-security-policy"]!;
  expect(policy).toMatch(/script-src 'self' 'nonce-[\w+/=]+' 'wasm-unsafe-eval';/);
  await expect(page.getByLabel("Email")).toBeVisible();
  expect(errors).toEqual([]); // the app's own scripts all carry the nonce
  const ran = await page.evaluate(() => {
    const script = document.createElement("script");
    script.textContent = "window.hacked = true";
    document.body.append(script);
    return "hacked" in window;
  });
  expect(ran).toBe(false);
  // A worker follows the policy of its own file.
  const worker = await page.request.get("/sw.js");
  expect(worker.headers()["content-security-policy"]).toContain("script-src 'self' 'wasm-unsafe-eval'");
});
