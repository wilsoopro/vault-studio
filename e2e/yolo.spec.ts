import { test, expect, gotoApp, openSettings, openSettingsSection, openSettingsTab } from "./fixtures";
import { pickAgent, startYolo } from "./pickers";

test.describe("YOLO mode", () => {
  test("activating YOLO shows a countdown banner that can be stopped", async ({ page, server }) => {
    await gotoApp(page, server);
    await startYolo(page, 30); // 30 minutes

    const banner = page.getByTestId("yolo-banner");
    await expect(banner).toBeVisible();
    // Countdown shows mm:ss and ticks down from ~30:00.
    await expect(page.getByTestId("yolo-countdown")).toContainText(":");

    await page.getByTestId("yolo-stop").click();
    await expect(banner).toBeHidden();
  });

  test("the denylist still blocks a catastrophic command in YOLO", async ({ page, server }) => {
    await gotoApp(page, server);
    await startYolo(page, 30);
    await expect(page.getByTestId("yolo-banner")).toBeVisible();
    // The chip counts the grant down while it runs.
    await expect(page.getByTestId("approval-mode")).toHaveAttribute("data-mode", "yolo");
    await expect(page.getByTestId("approval-mode")).toContainText(/No limits \d+ min/);
    // The timed row opens by itself while the mode runs: no click on More.
    await page.getByTestId("approval-mode").click();
    const row = page.getByTestId("approval-yolo");
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("aria-checked", "true");
    await expect(row).toContainText(/On for every chat: \d+ min left/);
    await expect(row.getByTestId("yolo-15")).toHaveText("Restart: 15 min");
    // "Less" could not close the pinned row, so it is switched off, not a dead button.
    await expect(page.getByTestId("approval-more")).toHaveText("Less");
    await expect(page.getByTestId("approval-more")).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("approval-panel")).toBeHidden();

    // The default `general` agent is read-only (no shell: the allowlist refuses first);
    // the denylist is the layer AFTER the allowlist, so drive an agent that has shell.
    await pickAgent(page, "coder");
    // Even with auto-approve on, `rm -rf /` is denylisted and never runs.
    await page.getByTestId("composer-input").fill('CALL:shell:{"command":"rm -rf /"}');
    await page.getByTestId("send-button").click();

    await expect(page.getByTestId("tool-blocked")).toBeVisible();
    await expect(page.getByTestId("tool-result")).toContainText("blocked: denylist");
  });

  test("No limits saved as the default has no timer, so the chat does not call it timed", async ({ page, server }) => {
    await gotoApp(page, server);
    await openSettings(page);
    await openSettingsTab(page, "assistant", true);
    await page.getByTestId("approval-yolo").check();
    await page.getByTestId("settings-save").click();
    await expect(page.getByTestId("settings-save-result")).toHaveText("✓ Saved");
    await gotoApp(page, server);
    const chip = page.getByTestId("approval-mode");
    await expect(chip).toHaveAttribute("data-mode", "yolo");
    await expect(chip.locator(".vs-chip-approval")).toHaveText("No limits");
    // No grant runs, so there is no countdown banner.
    await expect(page.getByTestId("yolo-banner")).toBeHidden();
    await chip.click();
    const row = page.getByTestId("approval-yolo");
    await expect(row).toHaveAttribute("data-untimed", "true");
    await expect(row.locator(".vs-approval-label")).toHaveText("No limits");
    await expect(row.locator(".vs-approval-desc")).toHaveText("Studio asks only before it sends anything. Risky. No timer runs: pick another level to end it for this chat.");
    await expect(page.getByTestId("approval-panel")).not.toContainText("for the time you pick");
    // Another level ends it for this chat.
    await page.getByTestId("approval-ask").click();
    await expect(chip).toHaveAttribute("data-mode", "ask");
  });

  test("the agent editor names the never-ask option with its warning and shows the chosen level's help line", async ({ page, server }) => {
    await gotoApp(page, server);
    await openSettings(page);
    await openSettingsSection(page, "agents");
    await page.getByTestId("agent-load-coder").click();
    const level = page.getByTestId("agent-approval");
    await expect(level.locator("option")).toHaveText(["Ask me", "Ask before changes", "Don't ask", "No limits: stop asking, except before a send (risky)"]);
    const help = page.getByTestId("agent-approval-help");
    await level.selectOption("trust");
    await expect(help).toHaveText("Studio asks only before it runs commands, sends anything or saves memories.");
    await level.selectOption("yolo");
    // Visible text under the select, not a tooltip.
    await expect(help).toBeVisible();
    await expect(help).toHaveText("Studio asks only before it sends anything. Risky.");
  });

  test("a YOLO grant auto-expires and reverts the mode", async ({ page, server }) => {
    await gotoApp(page, server);
    // Drive a short grant through the ?e2e test hook so expiry is quick.
    await page.evaluate(() => (window as unknown as { __vaultStudioTest: { activateYolo: (s: number) => void } }).__vaultStudioTest.activateYolo(2));
    await expect(page.getByTestId("yolo-banner")).toBeVisible();
    // After ~2s the grant expires and the banner disappears on its own.
    await expect(page.getByTestId("yolo-banner")).toBeHidden({ timeout: 6000 });
    // Mode reverted to the previous (default 'ask'), on the chip and in the menu.
    await expect(page.getByTestId("approval-mode")).toHaveAttribute("data-mode", "ask");
    await page.getByTestId("approval-mode").click();
    await expect(page.getByTestId("approval-ask")).toHaveAttribute("aria-checked", "true");
  });
});
