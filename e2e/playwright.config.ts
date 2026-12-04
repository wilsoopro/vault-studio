/**
 * e2e/playwright.config.ts — e2e config.
 *
 * The suite starts its own server per worker (see fixtures.ts) with a temp
 * VAULT_STUDIO_HOME, so there is no global webServer here. Browsers: we use a
 * Chromium already present in the local cache and point executablePath at it so
 * no download is attempted. One worker keeps the server-restart test and the
 * global YOLO grant deterministic.
 */
import { defineConfig } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// A full chrome binary present in the Playwright browser cache (no download).
const cachedChrome = path.join(os.homedir(), ".cache", "ms-playwright", "chromium-1140", "chrome-linux", "chrome");
const launchOptions = {
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
  ...(fs.existsSync(cachedChrome) ? { executablePath: cachedChrome } : {}),
};

export default defineConfig({
  testDir: ".",
  testMatch: /.*\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: process.env["CI"] ? 1 : 0,
  reporter: [["list"]],
  timeout: 45_000,
  expect: { timeout: 8_000 },
  use: {
    headless: true,
    viewport: { width: 1366, height: 850 },
    // The first-run theme follows prefers-color-scheme (Playwright emulates
    // "light" by default). Pin "dark" so every spec keeps the historical dark
    // default; themes.spec.ts opens its own contexts to test both schemes.
    colorScheme: "dark",
    launchOptions,
    screenshot: "off",
    trace: "off",
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
