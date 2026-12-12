/**
 * e2e/setup-wizard.spec.ts — the five-step first-run setup wizard on the mock
 * provider. A fresh home (no setup.json) opens the wizard by itself. The
 * specs here: a full run through all five steps (which AI, sign in, folders,
 * apps from a fixture pack, safety level) to a chat that answers, in under
 * 60 seconds; the skip-all path; resume after close and after a reload; the
 * AWS Bedrock path (the sign-in card); the sign-in tick after the poll; and
 * no scroll on any step at 1280x800 with no sideways scroll at 390 px.
 *
 * The agent tools' install and sign-in state is stubbed in the browser
 * (GET /api/cli), so the specs read the same on a machine that has the tools
 * and on one that does not. No tool, npx or uvx package is ever started: the
 * one app that is connected launches this repo's fixture server.
 *
 * With VS_SHOTS_DIR set it also saves a screenshot of each step at 1280 wide
 * and of step 3 at 390 wide.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { test, expect, appUrl, openSettings, closeSettings } from "./fixtures";

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "server", "mcp", "__fixtures__", "echo-server.mjs");

const shotsDir = process.env["VS_SHOTS_DIR"];
async function shot(page: Page, name: string): Promise<void> {
  if (!shotsDir) return;
  fs.mkdirSync(shotsDir, { recursive: true });
  await page.screenshot({ path: path.join(shotsDir, name) });
}

type ToolState = { installed: boolean; auth: "ok" | "login-needed" | "unknown" };
const TOOLS = { claude: "Claude Code", antigravity: "Antigravity CLI", codex: "Codex CLI", kiro: "Kiro CLI" } as const;

/** Answer GET /api/cli from the test: every tool as `state()` says at that moment. */
async function stubTools(page: Page, state: () => ToolState): Promise<void> {
  await page.route(/\/api\/cli(\?.*)?$/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const clis = Object.entries(TOOLS).map(([id, label]) => ({ id, label, binary: id, ...state(), loginHint: "", installHint: "", engineEnabled: false, chatEnabled: false, useOwnConfig: false }));
    await route.fulfill({ json: { clis } });
  });
}
const notInstalled = (): ToolState => ({ installed: false, auth: "unknown" });

/** The step fits its screen: the wizard card does not scroll, and the page has no sideways scroll. */
async function expectNoScroll(page: Page, label: string): Promise<void> {
  const m = await page.evaluate(() => {
    const card = document.querySelector(".vs-setup-card") as HTMLElement;
    const doc = document.documentElement;
    return { cardScroll: card.scrollHeight - card.clientHeight, cardSide: card.scrollWidth - card.clientWidth, pageSide: doc.scrollWidth - doc.clientWidth };
  });
  expect(m, label).toEqual({ cardScroll: 0, cardSide: 0, pageSide: 0 });
}

/** Start from a home that never finished setup. */
function freshHome(server: { home: string }): void {
  // boot.ts marks setup finished for every other spec; these start fresh.
  fs.rmSync(path.join(server.home, "setup.json"), { force: true });
}

const title = (page: Page) => page.getByTestId("setup-step-title");

test.describe("setup wizard: five steps", () => {
  test("fresh home: a full run through all five steps ends in a chat that answers, in under 60 s", async ({ page, server }) => {
    freshHome(server);
    // A notes folder with one project in it, for step 3.
    fs.mkdirSync(path.join(server.root, "workspace", "alpha"), { recursive: true });
    fs.writeFileSync(path.join(server.root, "workspace", "alpha", "STATE.md"), "# Alpha\n");
    // A local app pack whose one app launches this repo's fixture server, for step 4.
    const pack = { presets: [{ id: "echo-app", name: "Echo app", description: "A fixture app for this test.", transport: "stdio", command: process.execPath, args: [fixture] }] };
    fs.writeFileSync(path.join(server.home, "mcp-presets.local.json"), JSON.stringify(pack));
    await stubTools(page, notInstalled);
    await page.setViewportSize({ width: 1280, height: 800 });
    // No progress-bar animation, so a screenshot shows the bar where it ends.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const started = Date.now();
    await page.goto(appUrl(server));

    const wizard = page.getByTestId("setup-wizard");
    await expect(wizard).toBeVisible();

    // 1. Which AI do you use? Five answers as one list; no demo choice, no key field.
    await expect(title(page)).toHaveText("Step 1 of 5: Which AI do you use?");
    for (const id of ["claude", "codex", "gemini", "kiro", "bedrock"]) await expect(page.getByTestId(`setup-ai-${id}`)).toBeVisible();
    await expect(page.getByTestId("setup-ai-list").locator("label")).toHaveCount(5);
    await expect(wizard.locator('input[type="password"]')).toHaveCount(0);
    // Next with nothing picked is one red line with the fix.
    await page.getByTestId("setup-next").click();
    await expect(page.getByTestId("setup-error")).toHaveText("Pick an AI, or press Skip for now.");
    await page.getByTestId("setup-ai-claude").click();
    await expect(page.getByTestId("setup-ai-claude")).toHaveAttribute("data-selected", "true");
    await expect(page.getByTestId("setup-error")).toHaveCount(0);
    await expectNoScroll(page, "step 1 at 1280x800");
    await shot(page, "step1-ai-1280.png");
    await page.getByTestId("setup-next").click();

    // 2. Sign in: the tool is not installed here, which is grey with an Install link, never red.
    await expect(title(page)).toHaveText("Step 2 of 5: Sign in");
    await expect(page.getByTestId("setup-signin")).toHaveAttribute("data-phase", "missing");
    await expect(page.getByTestId("setup-signin-missing")).toHaveText("Not installed");
    await expect(page.getByTestId("setup-signin-install")).toHaveAttribute("href", /^https:\/\//);
    await expect(page.getByTestId("setup-signin-button")).toHaveCount(0);
    await expect(wizard.locator('[role="alert"]')).toHaveCount(0);
    await expectNoScroll(page, "step 2 at 1280x800");
    await shot(page, "step2-signin-1280.png");
    // Next on a tool that is not installed moves on with no red line; the step counts as skipped.
    await page.getByTestId("setup-next").click();
    await expect(page.getByTestId("setup-error")).toHaveCount(0);

    // 3. Add your folders: the grant is stated before the add; the result says what was found.
    await expect(title(page)).toHaveText("Step 3 of 5: Add your folders");
    await expect(page.getByTestId("brain-grant-help")).toHaveText("Studio can read and write in folders you add.");
    await expect(page.getByTestId("brain-drive-hint")).toContainText("Using Google Drive?");
    await expectNoScroll(page, "step 3 at 1280x800");
    await page.getByTestId("setup-add-folder").click();
    const picker = page.getByTestId("folder-picker");
    await expect(picker).toBeVisible();
    await page.getByTestId("folder-picker-dir-workspace").click();
    await expect(page.getByTestId("folder-picker-crumbs")).toContainText("workspace");
    await page.getByTestId("folder-picker-use").click();
    await expect(picker).toHaveCount(0);
    await expect(page.getByTestId("brain-add-result")).toContainText("Found 1 project.");
    await expect(page.getByTestId("setup-folders")).toContainText(path.join(server.root, "workspace"));
    await shot(page, "step3-folders-1280.png");
    if (shotsDir) {
      await page.setViewportSize({ width: 390, height: 844 });
      await shot(page, "step3-folders-390.png");
      await page.setViewportSize({ width: 1280, height: 800 });
    }
    await page.getByTestId("setup-next").click();

    // 4. Connect apps: the import line always says something; one Connect tests the app, then switches it on.
    await expect(title(page)).toHaveText("Step 4 of 5: Connect apps");
    await expect(page.getByTestId("mcp-import-line-text")).toHaveText(/^(Found \d+ tools? already set up in .+\. Use them\?|None found in Kiro or Claude Code\.|No new tools found\. .+)$/);
    const main = page.getByTestId("setup-apps");
    for (const id of ["gmail", "google-drive", "calendar"]) await expect(main.getByTestId(`mcp-app-${id}`)).toBeVisible();
    await expect(main.locator("> li")).toHaveCount(3);
    // The Google cards say they start read-only; the other apps wait behind More apps.
    await expect(main.getByTestId("mcp-app-gmail")).toContainText("Starts read-only");
    await expect(page.getByTestId("mcp-app-outlook")).toBeHidden();
    await expectNoScroll(page, "step 4 at 1280x800");
    await shot(page, "step4-apps-1280.png");
    await page.getByTestId("setup-more-apps").locator("> summary").click();
    for (const id of ["outlook", "slack", "browser"]) await expect(page.getByTestId(`mcp-app-${id}`)).toBeVisible();
    await page.getByTestId("mcp-preset-echo-app-connect").click();
    await expect(page.getByTestId("mcp-preset-echo-app-ok")).toHaveText("✓ Connected");
    await expect(page.getByTestId("setup-apps-ok")).toHaveText("1 app connected");
    await page.getByTestId("setup-next").click();

    // 5. Safety level: the shipped Ask me is safer than the suggestion, so it stays selected.
    await expect(title(page)).toHaveText("Step 5 of 5: Safety level");
    await expect(page.getByTestId("setup-safety-ask")).toHaveAttribute("data-selected", "true");
    await page.getByTestId("setup-safety-trust-reads").click();
    await expect(page.getByTestId("setup-safety-trust-reads")).toHaveAttribute("data-selected", "true");
    await expectNoScroll(page, "step 5 at 1280x800");
    await shot(page, "step5-safety-1280.png");
    await page.getByTestId("setup-next").click();

    // End: one summary line. Sign in was skipped, so four of five; the demo AI stays the chat AI.
    await expect(title(page)).toHaveText("You are set up");
    await expect(page.getByTestId("setup-summary")).toHaveText("4 of 5 steps done. The demo AI is your chat AI.");
    await expect(page.getByTestId("setup-steps-sign-in")).toHaveAttribute("data-mark", "skipped");
    await expect(page.getByTestId("setup-skip")).toHaveCount(0);
    await expectNoScroll(page, "end screen at 1280x800");
    await shot(page, "end-1280.png");
    await page.getByTestId("setup-start-chat").click();
    await expect(wizard).toHaveCount(0);

    // A working chat.
    await page.getByTestId("composer-input").fill("hi");
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("assistant-message")).toContainText("echo: hi");
    expect(Date.now() - started, "the full run takes under 60 s").toBeLessThan(60_000);

    const saved = JSON.parse(fs.readFileSync(path.join(server.home, "setup.json"), "utf8")) as { completedAt?: string; safetyChosenAt?: string; wizard?: number };
    expect(typeof saved.completedAt).toBe("string");
    expect(typeof saved.safetyChosenAt).toBe("string");
    expect(saved.wizard).toBe(2);
    const config = JSON.parse(fs.readFileSync(path.join(server.home, "config.json"), "utf8")) as { approvalDefault: string; defaultProvider: string; brain: { roots: string[] } };
    expect(config.approvalDefault).toBe("trust-reads");
    expect(config.defaultProvider).toBe("mock");
    expect(config.brain.roots).toEqual([path.join(server.root, "workspace")]);

    // Reload: the status says complete, so the wizard does not open again.
    const statusRead = page.waitForResponse((r) => r.url().includes("/api/setup/status"));
    await page.reload();
    expect((await (await statusRead).json()) as { complete: boolean }).toMatchObject({ complete: true, steps: { safety: { chosen: true } } });
    await expect(page.getByTestId("sidebar")).toBeVisible();
    await expect(wizard).toHaveCount(0);
  });

  test("skip-all: five skips reach the end, nothing is changed, and the chat still answers", async ({ page, server }) => {
    freshHome(server);
    await stubTools(page, notInstalled);
    const before = fs.readFileSync(path.join(server.home, "config.json"), "utf8");
    await page.goto(appUrl(server));
    await expect(page.getByTestId("setup-wizard")).toBeVisible();
    for (let n = 1; n <= 5; n++) {
      await expect(title(page)).toContainText(`Step ${n} of 5:`);
      await page.getByTestId("setup-skip").click();
    }
    await expect(page.getByTestId("setup-summary")).toHaveText("0 of 5 steps done. The demo AI is your chat AI.");
    for (const id of ["ai", "sign-in", "folders", "apps", "safety"]) await expect(page.getByTestId(`setup-steps-${id}`)).toHaveAttribute("data-mark", "skipped");
    await page.getByTestId("setup-start-chat").click();
    await expect(page.getByTestId("setup-wizard")).toHaveCount(0);
    await page.getByTestId("composer-input").fill("hi");
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("assistant-message")).toContainText("echo: hi");
    // Finished, but no safety level was chosen and config.json is as it was.
    const saved = JSON.parse(fs.readFileSync(path.join(server.home, "setup.json"), "utf8")) as { completedAt?: string; safetyChosenAt?: string };
    expect(typeof saved.completedAt).toBe("string");
    expect(saved.safetyChosenAt).toBeUndefined();
    expect(fs.readFileSync(path.join(server.home, "config.json"), "utf8")).toBe(before);
  });

  test("resume: closing and reopening, and a reload, come back to the same step", async ({ page, server }) => {
    await stubTools(page, notInstalled);
    await page.goto(appUrl(server));
    await expect(page.getByTestId("sidebar")).toBeVisible();
    await expect(page.getByTestId("setup-wizard")).toHaveCount(0);
    await openSettings(page);
    await page.getByTestId("settings-run-setup").click();
    // Settings is a page: the wizard opens over it, on step 1.
    await expect(title(page)).toHaveText("Step 1 of 5: Which AI do you use?");
    await page.getByTestId("setup-ai-kiro").click();
    await page.getByTestId("setup-next").click();
    await page.getByTestId("setup-skip").click();
    await expect(title(page)).toHaveText("Step 3 of 5: Add your folders");
    await page.getByTestId("setup-close").click();
    await expect(page.getByTestId("setup-wizard")).toHaveCount(0);

    // Reopened from Settings: step 3, with step 1 saved and step 2 skipped.
    await page.getByTestId("settings-run-setup").click();
    await expect(title(page)).toHaveText("Step 3 of 5: Add your folders");
    await expect(page.getByTestId("setup-steps-ai")).toHaveAttribute("data-mark", "saved");
    await expect(page.getByTestId("setup-steps-sign-in")).toHaveAttribute("data-mark", "skipped");
    // Back to step 2: it still knows the AI picked on step 1.
    await page.getByTestId("setup-back").click();
    await expect(page.getByTestId("setup-signin")).toContainText("Kiro");
    await page.getByTestId("setup-close").click();

    // After a reload, reopened from the Home bar: step 2 again.
    await page.goto(appUrl(server, "intro=skip&view=home"));
    await page.getByTestId("home-setup-bar").click();
    await expect(title(page)).toHaveText("Step 2 of 5: Sign in");
    await expect(page.getByTestId("setup-signin")).toContainText("Kiro");
    await page.getByTestId("setup-close").click();
    await expect(page.getByTestId("setup-wizard")).toHaveCount(0);
  });

  test("AWS Bedrock: step 2 shows the sign-in card, and Next waits for a passing test", async ({ page, server }) => {
    await stubTools(page, notInstalled);
    await page.goto(appUrl(server));
    await expect(page.getByTestId("sidebar")).toBeVisible();
    await openSettings(page);
    await page.getByTestId("settings-run-setup").click();
    await page.getByTestId("setup-ai-bedrock").click();
    await page.getByTestId("setup-next").click();
    await expect(title(page)).toHaveText("Step 2 of 5: Sign in");
    // (Settings, behind the wizard, has its own copy of the card: look inside the step.)
    const step = page.getByTestId("setup-step-sign-in");
    await expect(step.getByTestId("setup-signin")).toHaveAttribute("data-target", "bedrock");
    await expect(step.getByTestId("bedrock-card")).toBeVisible();
    await expect(step.getByTestId("bedrock-choice-signin")).toHaveAttribute("data-selected", "true");
    await expect(step.getByTestId("setup-signin-button")).toHaveCount(0);
    await expect(step.getByTestId("setup-signin-ok")).toHaveCount(0);
    // The card in its default state fits the screen with the wizard around it.
    await page.setViewportSize({ width: 1280, height: 800 });
    await expectNoScroll(page, "step 2 with the AWS Bedrock card at 1280x800");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), "the card at 390 px").toBe(0);
    await page.setViewportSize({ width: 1280, height: 800 });
    // AWS Bedrock is the chat default from step 1 on, as in Settings.
    const config = JSON.parse(fs.readFileSync(path.join(server.home, "config.json"), "utf8")) as { defaultProvider: string };
    expect(config.defaultProvider).toBe("bedrock");
    // No test has passed: Next is one red line with the fix; Skip for now still moves on.
    await page.getByTestId("setup-next").click();
    await expect(page.getByTestId("setup-error")).toHaveText("Not signed in yet. Press Test connection, or press Skip for now.");
    await page.getByTestId("setup-skip").click();
    await expect(title(page)).toHaveText("Step 3 of 5: Add your folders");
    await page.getByTestId("setup-close").click();
  });

  test("sign in: the button opens the tool's window, Studio checks by itself, and the tick appears", async ({ page, server }) => {
    // The tool is installed and not signed in; it reports a sign-in once the window was "used".
    let signedIn = false;
    let logins = 0;
    await stubTools(page, () => ({ installed: true, auth: signedIn ? "ok" : "login-needed" }));
    await page.route(/\/api\/cli\/claude\/login$/, async (route) => {
      logins += 1;
      await route.fulfill({ json: { ok: true } });
    });
    await page.goto(appUrl(server));
    await expect(page.getByTestId("sidebar")).toBeVisible();
    await openSettings(page);
    await page.getByTestId("settings-run-setup").click();
    await page.getByTestId("setup-ai-claude").click();
    await page.getByTestId("setup-next").click();
    const step = page.getByTestId("setup-signin");
    await expect(step).toHaveAttribute("data-phase", "idle");
    await expect(page.getByTestId("setup-signin-help")).toHaveText("The tool opens its own window. Studio never sees your password.");
    await page.getByTestId("setup-signin-button").click();
    await expect(step).toHaveAttribute("data-phase", "working");
    await expect(page.getByTestId("setup-signin-help")).toHaveText("Finish in the window that opened. Studio checks every few seconds.");
    expect(logins).toBe(1);
    // The user finishes in the tool's window: the next 3-second check finds it, with no click here.
    signedIn = true;
    await expect(page.getByTestId("setup-signin-ok")).toHaveText("Signed in");
    await expect(step).toHaveAttribute("data-phase", "done");
    await expect(page.getByTestId("setup-signin-button")).toHaveText("Sign in again");
    await page.getByTestId("setup-close").click();
  });

  test("sign in: Check again reads the tool afresh; a window that cannot open is one red line", async ({ page, server }) => {
    let signedIn = false;
    await stubTools(page, () => ({ installed: true, auth: signedIn ? "ok" : "login-needed" }));
    await page.route(/\/api\/cli\/claude\/login$/, (route) => route.fulfill({ status: 500, json: { error: "no display is available" } }));
    await page.goto(appUrl(server));
    await expect(page.getByTestId("sidebar")).toBeVisible();
    await openSettings(page);
    await page.getByTestId("settings-run-setup").click();
    await page.getByTestId("setup-ai-claude").click();
    await page.getByTestId("setup-next").click();
    await page.getByTestId("setup-signin-button").click();
    await expect(page.getByTestId("setup-signin-error")).toHaveText("The sign-in window did not open: no display is available. Press Sign in again.");
    await expect(page.getByTestId("setup-signin")).toHaveAttribute("data-phase", "failed");
    signedIn = true;
    await page.getByTestId("setup-signin-check").click();
    await expect(page.getByTestId("setup-signin-ok")).toHaveText("Signed in");
    await expect(page.getByTestId("setup-signin-error")).toHaveCount(0);
    await page.getByTestId("setup-close").click();
  });

  test("every step fits 1280x800 with no scroll, and has no sideways scroll at 390 px", async ({ page, server }) => {
    await stubTools(page, () => ({ installed: true, auth: "login-needed" }));
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(appUrl(server));
    await expect(page.getByTestId("sidebar")).toBeVisible();
    await openSettings(page);
    await page.getByTestId("settings-run-setup").click();
    const steps = ["Which AI do you use?", "Sign in", "Add your folders", "Connect apps", "Safety level"];
    for (const [i, question] of steps.entries()) {
      await expect(title(page)).toHaveText(`Step ${i + 1} of 5: ${question}`);
      // Step 4 reads its app list: measure once it is there.
      if (i === 3) await expect(page.getByTestId("setup-apps")).toBeVisible();
      await expectNoScroll(page, `step ${i + 1} at 1280x800`);
      await page.setViewportSize({ width: 390, height: 844 });
      const side = await page.evaluate(() => {
        const card = document.querySelector(".vs-setup-card") as HTMLElement;
        return { card: card.scrollWidth - card.clientWidth, page: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      });
      expect(side, `step ${i + 1} at 390 px`).toEqual({ card: 0, page: 0 });
      // The buttons stay on screen on a phone.
      await expect(page.getByTestId("setup-next")).toBeInViewport();
      await page.setViewportSize({ width: 1280, height: 800 });
      // Step 1 moves on with a pick (the sign-in step then has a tool to show); the rest are skipped.
      if (i === 0) {
        await page.getByTestId("setup-ai-claude").click();
        await page.getByTestId("setup-next").click();
      } else await page.getByTestId("setup-skip").click();
    }
    await expect(title(page)).toHaveText("You are set up");
    await expectNoScroll(page, "end screen at 1280x800");
    await page.getByTestId("setup-close").click();
  });

  test("vs-anim: the step heading takes focus on each step change; the budget prompt steps aside while open", async ({ page, server }) => {
    await stubTools(page, notInstalled);
    await page.goto(appUrl(server));
    await expect(page.getByTestId("sidebar")).toBeVisible();
    // The budget is off on this home, so the composer offers to set one...
    await expect(page.getByTestId("composer-budget-prompt")).toBeVisible();
    await openSettings(page);
    await page.getByTestId("settings-run-setup").click();
    await expect(title(page)).toBeFocused();
    // ...but not while the wizard is open.
    await expect(page.getByTestId("composer-budget-prompt")).toHaveCount(0);
    await page.getByTestId("setup-skip").click();
    await expect(title(page)).toHaveText("Step 2 of 5: Sign in");
    await expect(title(page)).toBeFocused();
    await expect(page.getByTestId("setup-step-panel")).toHaveAttribute("data-dir", "forward");
    await page.getByTestId("setup-back").click();
    await expect(title(page)).toHaveText("Step 1 of 5: Which AI do you use?");
    await expect(title(page)).toBeFocused();
    await expect(page.getByTestId("setup-step-panel")).toHaveAttribute("data-dir", "back");
    await page.getByTestId("setup-close").click();
    await expect(page.getByTestId("setup-wizard")).toHaveCount(0);
    // Settings is a page now: back on chat, the composer offers the budget again.
    await closeSettings(page);
    await expect(page.getByTestId("composer-budget-prompt")).toBeVisible();
  });
});
