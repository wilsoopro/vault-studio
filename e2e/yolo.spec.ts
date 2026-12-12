import { test, expect, gotoApp } from "./fixtures";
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

    // The default `general` agent is read-only (no shell: the allowlist refuses first);
    // the denylist is the layer AFTER the allowlist, so drive an agent that has shell.
    await pickAgent(page, "coder");
    // Even with auto-approve on, `rm -rf /` is denylisted and never runs.
    await page.getByTestId("composer-input").fill('CALL:shell:{"command":"rm -rf /"}');
    await page.getByTestId("send-button").click();

    await expect(page.getByTestId("tool-blocked")).toBeVisible();
    await expect(page.getByTestId("tool-result")).toContainText("blocked: denylist");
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
