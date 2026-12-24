import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { createSubject, signIn } from "./helpers";

// A faked reply can still be on its way when a test ends, and would fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

test("onboarding sets how Owl answers and opens the sample", async ({ page }) => {
  await page.goto("/signin");
  await page.getByLabel("Email").fill(`welcome-${crypto.randomUUID().slice(0, 8)}@example.com`);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/welcome/);
  await page.getByLabel("Name (optional)").fill("Asha");
  await page.getByLabel("Answer language").selectOption("kn");
  await page.getByLabel("Explanation style").selectOption("simplify");
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page.getByRole("heading", { name: "Where do you want to start?" })).toBeFocused();
  await page.getByRole("button", { name: /Prepare for an upcoming exam/ }).click();
  await expect(page.getByLabel("Exam date")).toHaveAttribute("required", "");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Explore with a sample/ }).click();
  await page.getByRole("link", { name: /operating-systems-sample/ }).click({ timeout: 30_000 });
  await page.getByRole("button", { name: "Ask Owl" }).click();
  await expect(page.getByLabel("Explanation style")).toHaveValue("simplify");
  await expect(page.getByLabel("Answer language")).toHaveValue("kn");
  await page.getByLabel("Your question").fill("Explain the banker's algorithm");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByRole("article", { name: "Answer", exact: true })).toContainText("From your material");

  // The welcome does not come back.
  await page.goto("/");
  await expect(page.getByText(/^Good \w+, Asha\.$/)).toBeVisible();
});

test("settings, data export and account deletion", async ({ page }) => {
  await signIn(page, "leaver");
  await createSubject(page, "Thermodynamics");
  await page.getByRole("button", { name: "Account and settings" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  await page.getByLabel("Name (optional)").fill("Ravi");
  await page.getByText("Study details (optional)").click();
  await page.getByLabel("Minutes a day for study").fill("40");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Name (optional)")).toHaveValue("Ravi");

  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download my data" }).click();
  const data = JSON.parse(await readFile(await (await downloading).path(), "utf8"));
  expect(data.subjects[0].name).toBe("Thermodynamics");
  expect(data.profiles[0].daily_minutes).toBe(40);
  const email: string = data.profiles[0].email;

  await page.getByRole("button", { name: "Delete my account" }).click();
  await page.getByLabel(/to confirm$/).fill("someone@example.com");
  await page.getByRole("button", { name: "Delete everything" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("not the email address");
  await page.getByLabel(/to confirm$/).fill(email);
  await page.getByRole("button", { name: "Delete everything" }).click();
  await expect(page).toHaveURL(/signin/);

  // Signing in again with the same email starts from nothing.
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/welcome/);
  await expect(page.getByLabel("Name (optional)")).toHaveValue("");
});

test("password reset screens, with the sign-in service simulated", async ({ page }) => {
  await page.route("**/api/v1/config", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...(await response.json()), auth_mode: "supabase" } });
  });
  const sent: string[] = [];
  await page.route("**/api/v1/auth/recover**", (route) => {
    sent.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 204 });
  });
  let refused = true;
  await page.route("**/api/v1/auth/password", (route) => {
    const reply = refused ? { status: 401, json: { detail: "That password was not accepted." } } : { status: 204 };
    refused = false;
    return route.fulfill(reply);
  });

  await page.goto("/signin");
  await page.getByRole("button", { name: "Forgot your password?" }).click();
  await expect(page.getByLabel("Password")).toBeHidden();
  await page.getByLabel("Email").fill("student@example.com");
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByText("If that email has an account")).toBeVisible();

  await page.goto("/reset?token_hash=abc");
  await expect(page).toHaveURL(/\/reset$/); // the link does not stay in the address bar
  expect(sent).toEqual(["/api/v1/auth/recover"]); // opening the page does not use the link up
  await page.getByLabel("New password").fill("first-choice");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("That password was not accepted.")).toBeVisible();
  await page.getByLabel("New password").fill("second-choice");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("Your password has been changed.")).toBeVisible();
  expect(sent).toEqual(["/api/v1/auth/recover", "/api/v1/auth/recover/verify"]);
});
