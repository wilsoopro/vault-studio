/**
 * e2e/screenshots.spec.ts — takes the pictures the docs show (docs/screenshots).
 *
 * Every picture is the app as a new public user sees it: a fresh data home,
 * Simple view (no stored menu choice), dark theme, 1366x850 (phone: 390x844).
 * Answers that depend on the computer running the suite are held fixed so no
 * picture shows this machine: no AI tool installed, nothing found to import,
 * the Site Decoder program not found. Before each picture the page text is
 * checked for the user name, the home folder, the host name and the sign-in
 * token. Each test has its own server (fixtures.ts), so nothing here is left
 * behind for another spec.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "@playwright/test";
import { test, expect, appUrl, openSettings, openSettingsSection, type ServerHandle } from "./fixtures";
import { makeRepo } from "./builds-helpers";

const shotsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "docs", "screenshots");
const DESKTOP = { width: 1366, height: 850 };
const PHONE = { width: 390, height: 844 };
const CLI_NAMES = { claude: "Claude Code", antigravity: "Antigravity CLI", codex: "Codex CLI", kiro: "Kiro CLI" };

const view = (server: ServerHandle, id: string): string => appUrl(server, `intro=skip&view=${id}`);

/** A new user's browser: no stored menu choice, and the machine-specific answers held fixed. */
async function open(browser: Browser, viewport: { width: number; height: number }): Promise<Page> {
  const ctx = await browser.newContext({ viewport, colorScheme: "dark", reducedMotion: "reduce" });
  const page = await ctx.newPage();
  // No AI tool is installed.
  await page.route(/\/api\/cli(\?.*)?$/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const clis = Object.entries(CLI_NAMES).map(([id, label]) => ({ id, label, binary: id, installed: false, auth: "unknown", loginHint: "", installHint: "", engineEnabled: false, chatEnabled: false, useOwnConfig: false }));
    await route.fulfill({ json: { clis } });
  });
  // The import scan (a dry run) finds nothing in another tool's settings.
  await page.route(/\/api\/mcp\/import\?/, async (route) => {
    const body = route.request().postDataJSON() as { dryRun?: boolean } | null;
    if (!body?.dryRun) return route.fallback();
    const source = new URL(route.request().url()).searchParams.get("source");
    await route.fulfill({ json: { source, dryRun: true, files: [], found: [], conflicts: [] } });
  });
  // No AWS CLI and no AWS settings file, so no profile name can show.
  await page.route(/\/api\/tools\/aws$/, async (route) => {
    await route.fulfill({ json: { cli: { installed: false }, configFile: "missing", profiles: [] } });
  });
  // The Site Decoder program is not on this computer.
  await page.route(/\/api\/slacker\/status$/, async (route) => {
    const real = (await (await route.fetch()).json()) as Record<string, unknown>;
    await route.fulfill({ json: { ...real, configured: false, hasCommand: false, detected: false, installed: false, ready: false } });
  });
  return page;
}

/**
 * Report all five setup steps as done, so Home is what it is after setup.
 * The e2e home cannot sign in to a real AI or connect a real app; chat stays on the Demo AI.
 */
async function reportSetupFinished(page: Page): Promise<void> {
  await page.route(/\/api\/setup\/status(\?.*)?$/, async (route) => {
    const real = (await (await route.fetch()).json()) as { steps: Record<string, Record<string, unknown>> };
    const steps = {
      ...real.steps,
      provider: { ...real.steps["provider"], type: "anthropic", configured: true, tested: true, done: true },
      folders: { ...real.steps["folders"], custom: true, done: true },
      safety: { chosen: true, done: true },
    };
    await route.fulfill({ json: { ...real, complete: true, steps } });
  });
  await page.route(/\/api\/mcp\/servers$/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({ json: { servers: [{ id: "mail", enabled: true }] } });
  });
}

/**
 * Report the folders and safety steps as a fresh install does. The e2e home starts with
 * its own workspace folder and a finished-setup record, which would tick both in Settings.
 */
async function reportSetupNotStarted(page: Page): Promise<void> {
  await page.route(/\/api\/setup\/status(\?.*)?$/, async (route) => {
    const real = (await (await route.fetch()).json()) as { steps: Record<string, Record<string, unknown>> };
    const steps = { ...real.steps, folders: { ...real.steps["folders"], custom: false, done: false }, safety: { chosen: false, done: false } };
    await route.fulfill({ json: { ...real, steps } });
  });
}

/** Take one docs picture, after checking that nothing on the page names this machine. */
async function shot(page: Page, server: ServerHandle, name: string): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const text = await page.locator("body").innerText();
  for (const secret of [os.userInfo().username, os.homedir(), os.hostname(), server.token]) {
    expect(text.includes(secret), `${name} shows "${secret === server.token ? "the sign-in token" : secret}"`).toBe(false);
  }
  await page.screenshot({ path: path.join(shotsDir, name) });
}

test.describe("docs screenshots", () => {
  test.beforeAll(() => {
    fs.mkdirSync(shotsDir, { recursive: true });
  });

  test("setup: the first and the last step", async ({ browser, server }) => {
    // A home that never finished setup opens the wizard by itself.
    fs.rmSync(path.join(server.home, "setup.json"), { force: true });
    const page = await open(browser, DESKTOP);
    await page.goto(view(server, "home"));
    await page.getByTestId("setup-step-title").filter({ hasText: "Step 1 of 5" }).waitFor();
    await page.getByTestId("setup-ai-list").waitFor();
    await shot(page, server, "setup-step1.png");

    for (let i = 0; i < 4; i++) await page.getByTestId("setup-skip").click();
    await page.getByTestId("setup-step-title").filter({ hasText: "Step 5 of 5" }).waitFor();
    await page.getByTestId("setup-safety-list").waitFor();
    await shot(page, server, "setup-step5.png");
    await page.context().close();
  });

  test("chat, the safety menu and Home, on a desktop and a phone", async ({ browser, server }) => {
    const page = await open(browser, DESKTOP);
    await reportSetupFinished(page);
    await page.goto(view(server, "chat"));
    await page.getByTestId("composer-input").fill("Plan a quiet weekend in Lisbon for two.");
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("assistant-message")).toContainText("Lisbon");
    await expect(page.locator('[aria-busy="true"]:visible')).toHaveCount(0);
    // Name the chat the way a user would (Rename asks in a browser prompt).
    page.once("dialog", (d) => void d.accept("Weekend in Lisbon"));
    await page.getByTestId("session-rename").click();
    await expect(page.getByTestId("session-row")).toContainText("Weekend in Lisbon");
    // Leave no hover or focus mark on the Rename link.
    await page.getByTestId("composer-input").click();
    await shot(page, server, "chat.png");

    await page.getByTestId("approval-mode").first().click();
    await page.getByRole("menu", { name: "Approval mode" }).waitFor();
    await shot(page, server, "safety-levels.png");
    await page.keyboard.press("Escape");

    await page.goto(view(server, "home"));
    await expect(page.getByTestId("home-pickup-chat")).toHaveCount(1);
    await expect(page.getByTestId("home-primary")).toHaveText("Start a chat");
    await expect(page.getByTestId("home-setup-bar")).toHaveCount(0);
    await shot(page, server, "home.png");
    await page.context().close();

    const phone = await open(browser, PHONE);
    await reportSetupFinished(phone);
    await phone.goto(view(server, "home"));
    await expect(phone.getByTestId("home-pickup-chat")).toHaveCount(1);
    await expect(phone.getByTestId("home-primary")).toHaveText("Start a chat");
    await shot(phone, server, "phone-home.png");

    await phone.getByTestId("home-pickup-chat").click();
    await phone.getByTestId("assistant-message").waitFor();
    await shot(phone, server, "phone-chat.png");
    await phone.context().close();
  });

  test("a project on its home, and Vault Brain with one starter project", async ({ browser, server }) => {
    // Builds need a git folder with a test command.
    const repo = makeRepo(server.root, "trip-planning");
    fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "trip-planning", private: true, scripts: { test: "node --version" } }));
    const page = await open(browser, DESKTOP);
    await page.goto(view(server, "builds"));
    await page.getByTestId("projects-empty-new").click();
    const form = page.getByTestId("ci-project-new-form");
    await form.getByTestId("ci-project-new-form-name").fill("Trip planning");
    await form.getByTestId("ci-project-new-form-from").selectOption("folder");
    await form.getByTestId("ci-project-new-form-pick").click();
    await page.getByTestId("folder-picker-dir-trip-planning").click();
    await page.getByTestId("folder-picker-use").click();
    await form.getByTestId("ci-project-new-form-save").click();
    const home = page.getByTestId("project-home");
    await home.getByTestId("project-new-build").waitFor();
    await home.getByTestId("project-notes-empty").waitFor();
    await shot(page, server, "projects.png");

    // The starter note makes the folder a Vault Brain project too.
    await home.getByTestId("project-starter").click();
    await expect(home.getByTestId("project-starter-msg")).toContainText("Starter made.");
    await expect(home.getByTestId("project-notes-empty")).toHaveCount(0);

    await page.goto(view(server, "brain"));
    await page.getByTestId("brain-stats").waitFor();
    await expect(page.getByTestId("brain-loading")).toHaveCount(0);
    await shot(page, server, "brain.png");
    await page.context().close();
  });

  test("Connections, and Settings: Your AI and Apps", async ({ browser, server }) => {
    const page = await open(browser, DESKTOP);
    await reportSetupNotStarted(page);
    await page.goto(view(server, "connections"));
    await page.getByTestId("connections-view").waitFor();
    await expect(page.locator('[aria-busy="true"]:visible')).toHaveCount(0);
    await shot(page, server, "connections.png");

    await openSettings(page);
    await page.getByTestId("settings-section-panel-ai").waitFor();
    await expect(page.getByTestId("bedrock-cli-checking")).toHaveCount(0);
    await expect(page.locator('[aria-busy="true"]:visible')).toHaveCount(0);
    await shot(page, server, "settings-your-ai.png");

    await openSettingsSection(page, "apps");
    await page.getByTestId("mcp-apps").waitFor();
    await expect(page.getByTestId("mcp-import-line")).toHaveAttribute("data-state", "none");
    await shot(page, server, "settings-apps.png");
    await page.context().close();
  });
});
