/**
 * e2e/setup-wizard.spec.ts — S7: the first-run setup wizard on the mock
 * provider. A fresh home (no setup.json) opens the wizard by itself; the spec
 * sees the four AI tools on step 1 and skips it (so the fixture's Mock stays),
 * loads the bundled prices, sets a $50 warn budget, picks a workspace folder
 * and a notes vault inside it with the folder picker, finishes, and chats
 * "hi" (the mock echoes it). After a reload the wizard stays closed:
 * setup.json now says it was finished.
 *
 * With VS_SHOTS_DIR set it also saves the README/report screenshots: steps
 * 1, 3 and 4 at 1280 wide and step 3 at 390 wide.
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect, appUrl, openSettings, closeSettings } from "./fixtures";

const shotsDir = process.env["VS_SHOTS_DIR"];
async function shot(page: Page, name: string): Promise<void> {
  if (!shotsDir) return;
  fs.mkdirSync(shotsDir, { recursive: true });
  await page.screenshot({ path: path.join(shotsDir, name) });
}

test.describe("setup wizard (S7)", () => {
  test("fresh home: wizard opens, four steps on mock, chat answers, and it stays closed on reload", async ({ page, server }) => {
    // boot.ts marks setup finished for every other spec; this one starts fresh.
    fs.rmSync(path.join(server.home, "setup.json"), { force: true });
    fs.mkdirSync(path.join(server.root, "workspace", "notes"), { recursive: true });
    await page.setViewportSize({ width: 1280, height: 800 });
    // No progress-bar animation, so a screenshot shows the bar where it ends.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(appUrl(server));

    const wizard = page.getByTestId("setup-wizard");
    await expect(wizard).toBeVisible();
    const title = page.getByTestId("setup-step-title");

    // 1. Choose your AI: the four agent CLIs (no Gemini CLI: Antigravity replaced
    // it) each with a state, then the API providers; no demo (mock) choice. The
    // step is skipped, so the fixture home's own mock provider stays in force.
    await expect(title).toHaveText("Step 1 of 4: Choose your AI");
    for (const id of ["claude", "kiro", "antigravity", "codex"]) {
      await expect(page.getByTestId(`setup-tool-${id}`)).toBeVisible();
      await expect(page.getByTestId(`setup-tool-state-${id}`)).not.toBeEmpty();
    }
    await expect(page.getByTestId("setup-tool-gemini")).toHaveCount(0);
    await expect(page.getByTestId("setup-choice-mock")).toHaveCount(0);
    await expect(page.getByTestId("setup-step-provider")).toContainText("Studio never sees your password");
    await shot(page, "step1-provider-1280.png");
    await page.getByTestId("setup-skip").click();

    // 2. Cost: bundled prices + $50 a month, warn.
    await expect(title).toHaveText("Step 2 of 4: Cost");
    await page.getByTestId("setup-load-prices").click();
    await expect(page.getByTestId("setup-prices-status")).toContainText(/Loaded \d+ bundled prices/);
    await expect(page.getByTestId("setup-budget-mode")).toHaveValue("warn");
    await page.getByTestId("setup-budget-amount").fill("50");
    await page.getByTestId("setup-next").click();

    // 3. Folders: pick a workspace folder, then the notes vault inside it.
    await expect(title).toHaveText("Step 3 of 4: Folders");
    await expect(page.getByTestId("setup-step-folders")).toContainText("Studio may only read and write inside these folders");
    await page.getByTestId("setup-pick-root").click();
    const picker = page.getByTestId("folder-picker");
    await expect(picker).toBeVisible();
    await page.getByTestId("folder-picker-dir-workspace").click();
    await expect(page.getByTestId("folder-picker-crumbs")).toContainText("workspace");
    await page.getByTestId("folder-picker-use").click();
    await expect(picker).toHaveCount(0);
    await expect(page.getByTestId("setup-roots")).toContainText(path.join(server.root, "workspace"));
    await expect(page.getByTestId("setup-folders-msg")).toContainText("Saved.");
    await page.getByTestId("setup-pick-vault").click();
    await expect(picker).toBeVisible();
    await page.getByTestId("folder-picker-dir-notes").click();
    await expect(page.getByTestId("folder-picker-crumbs")).toContainText("notes");
    await page.getByTestId("folder-picker-use").click();
    await expect(page.getByTestId("setup-vault")).toHaveText(path.join(server.root, "workspace", "notes"));
    await shot(page, "step3-folders-1280.png");
    if (shotsDir) {
      await page.setViewportSize({ width: 390, height: 844 });
      await shot(page, "step3-folders-390.png");
      await page.setViewportSize({ width: 1280, height: 800 });
    }
    await page.getByTestId("setup-next").click();

    // 4. Done: the summary is what the server now has in force.
    await expect(title).toHaveText("Step 4 of 4: Done");
    await expect(page.getByTestId("setup-summary-provider")).toContainText("mock");
    await expect(page.getByTestId("setup-summary-prices")).toContainText(/\d+ models priced/);
    await expect(page.getByTestId("setup-summary-budget")).toContainText("warn at $50 a month");
    await expect(page.getByTestId("setup-summary-folders")).toContainText("workspace");
    await expect(page.getByTestId("setup-summary-vault")).toContainText("notes");
    await expect(page.getByTestId("setup-summary-provider")).toContainText("(skipped)");
    await expect(page.getByTestId("setup-summary-clis")).toHaveCount(0);
    await shot(page, "step4-done-1280.png");
    await page.getByTestId("setup-open-chat").click();
    await expect(wizard).toHaveCount(0);
    // The budget is on now, so the composer no longer offers to set one.
    await expect(page.getByTestId("composer-budget-prompt")).toHaveCount(0);

    // A working chat.
    await page.getByTestId("composer-input").fill("hi");
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("assistant-message")).toContainText("echo: hi");

    const saved = JSON.parse(fs.readFileSync(path.join(server.home, "setup.json"), "utf8")) as { completedAt?: string };
    expect(typeof saved.completedAt).toBe("string");
    const config = JSON.parse(fs.readFileSync(path.join(server.home, "config.json"), "utf8")) as { budget: { mode: string; monthlyUsd: number }; vault: { root: string } };
    expect(config.budget).toMatchObject({ mode: "warn", monthlyUsd: 50 });
    expect(config.vault.root).toBe(path.join(server.root, "workspace", "notes"));

    // Reload: the status says complete, so the wizard does not open again.
    const statusRead = page.waitForResponse((r) => r.url().includes("/api/setup/status"));
    await page.reload();
    expect((await (await statusRead).json()) as { complete: boolean }).toMatchObject({ complete: true });
    await expect(page.getByTestId("sidebar")).toBeVisible();
    await expect(wizard).toHaveCount(0);
  });

  test("Settings > Run setup again opens it; Finish later closes it without finishing", async ({ page, server }) => {
    await page.goto(appUrl(server));
    await expect(page.getByTestId("sidebar")).toBeVisible();
    await expect(page.getByTestId("setup-wizard")).toHaveCount(0);
    await openSettings(page);
    await page.getByTestId("settings-run-setup").click();
    // Settings is a page now (Phase B): the wizard opens over it.
    await expect(page.getByTestId("setup-wizard")).toBeVisible();
    // Picking AWS Bedrock shows the sign-in card in place of the plain profile / region fields.
    // (Settings, behind the wizard, has its own copy of the card: look inside the step.)
    const stepOne = page.getByTestId("setup-step-provider");
    // Wait for the tool check to end: its result may move a selection the user has not made yet.
    await expect(page.getByTestId("setup-tool-claude")).toBeVisible();
    await expect(page.getByTestId("setup-tools-check")).toBeEnabled();
    await page.getByTestId("setup-choice-local").click();
    await page.getByTestId("setup-choice-bedrock").click();
    await expect(stepOne.getByTestId("bedrock-card")).toBeVisible();
    await expect(stepOne.getByTestId("bedrock-choice-signin")).toHaveAttribute("data-selected", "true");
    // The wizard's card has its own radio group: picking there leaves the Settings copy alone.
    await stepOne.getByTestId("bedrock-choice-keys").click();
    await expect(stepOne.getByTestId("bedrock-field-accessKeyId")).toBeVisible();
    await expect(page.getByTestId("providers-section").getByTestId("bedrock-choice-signin")).toHaveAttribute("data-selected", "true");
    await expect(page.getByTestId("setup-provider-region")).toHaveCount(0);
    await expect(page.getByTestId("setup-provider-test")).toHaveCount(0);
    await page.getByTestId("setup-choice-local").click();
    await expect(stepOne.getByTestId("bedrock-card")).toHaveCount(0);
    await page.getByTestId("setup-skip").click();
    await expect(page.getByTestId("setup-step-title")).toHaveText("Step 2 of 4: Cost");
    await page.getByTestId("setup-back").click();
    await expect(page.getByTestId("setup-step-title")).toHaveText("Step 1 of 4: Choose your AI");
    await page.getByTestId("setup-close").click();
    await expect(page.getByTestId("setup-wizard")).toHaveCount(0);
  });

  test("vs-anim: the step heading takes focus on each step change; the budget prompt steps aside while open", async ({ page, server }) => {
    await page.goto(appUrl(server));
    await expect(page.getByTestId("sidebar")).toBeVisible();
    // The budget is off on this home, so the composer offers to set one...
    await expect(page.getByTestId("composer-budget-prompt")).toBeVisible();
    await openSettings(page);
    await page.getByTestId("settings-run-setup").click();
    const title = page.getByTestId("setup-step-title");
    await expect(title).toBeFocused();
    // ...but not while the wizard (whose Cost step asks the same) is open.
    await expect(page.getByTestId("composer-budget-prompt")).toHaveCount(0);
    await page.getByTestId("setup-skip").click();
    await expect(title).toHaveText("Step 2 of 4: Cost");
    await expect(title).toBeFocused();
    await expect(page.getByTestId("setup-step-panel")).toHaveAttribute("data-dir", "forward");
    await page.getByTestId("setup-back").click();
    await expect(title).toHaveText("Step 1 of 4: Choose your AI");
    await expect(title).toBeFocused();
    await expect(page.getByTestId("setup-step-panel")).toHaveAttribute("data-dir", "back");
    await page.getByTestId("setup-close").click();
    await expect(page.getByTestId("setup-wizard")).toHaveCount(0);
    // Settings is a page now: back on chat, the composer offers the budget again.
    await closeSettings(page);
    await expect(page.getByTestId("composer-budget-prompt")).toBeVisible();
  });
});
