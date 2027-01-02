import { homedir } from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

// Uses the installed Edge on Windows. Elsewhere run `pnpm exec playwright install chromium` first.
const channel = process.env.CI || process.platform !== "win32" ? undefined : "msedge";

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  workers: 4,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  // The worker would hide requests from tests that fake a reply. offline.spec.ts turns it on.
  use: { serviceWorkers: "block", baseURL: "http://localhost:3000", channel, trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], channel, viewport: { width: 1280, height: 800 } } },
    { name: "phone", testMatch: "journey.spec.ts", use: { ...devices["Pixel 7"], channel, viewport: { width: 375, height: 812 } } },
  ],
  webServer: {
    // Needs `pnpm build` first. Runs the real API, database, queue and worker, with the labelled demo AI provider.
    command: "uv run --project ../../services/api python ../../scripts/dev.py --web-command start",
    url: "http://localhost:3000/api/v1/config",
    // Never reuse one: a running `pnpm dev` holds real study data, which the tests would write to.
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      // Not in the temporary folder, because cleaners remove the empty folders that PostgreSQL needs.
      MARGINOWL_HOME: path.join(homedir(), ".marginowl-e2e"),
      MARGINOWL_AI_PROVIDER: "demo",
      MARGINOWL_ADMIN_IDS: "6fe41c0e-5dbc-5a8a-9928-1f63ca183c6e", // the development id of admin@example.com
      ...(process.env.MARGINOWL_DATABASE_URL
        ? { MARGINOWL_DATABASE_URL: process.env.MARGINOWL_DATABASE_URL }
        : {}),
    },
  },
});
