/** Local-only config for navigation.spec.ts on a machine whose Playwright cache is not the Linux one. Set PW_CHROME to a Chromium/Edge executable. */
import { defineConfig } from "@playwright/test";

const executablePath = process.env["PW_CHROME"];
export default defineConfig({
  testDir: ".",
  testMatch: /navigation\.spec\.ts/,
  workers: 1,
  timeout: 60000,
  reporter: [["list"]],
  use: { launchOptions: { ...(executablePath ? { executablePath } : {}) }, headless: true, viewport: { width: 1366, height: 850 }, colorScheme: "dark" },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
