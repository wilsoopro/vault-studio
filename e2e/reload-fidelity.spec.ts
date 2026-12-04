import { test, expect, gotoApp } from "./fixtures";

/**
 * BUG 1: after a page reload a saved tool-call card used to lose its tool name
 * and arguments (the persisted tool turn carried only the result). This test
 * runs a real tool call, reloads the page, reopens the session, and asserts the
 * reloaded card shows the SAME tool name + args + result as the live one.
 */
test.describe("tool-call card survives a reload", () => {
  test("name, args and result are still visible after reloading", async ({ page, server }) => {
    await gotoApp(page, server);

    // Use the general agent (all built-in tools) and trust-reads so the readOnly
    // read_file auto-approves and the round-trip completes without a click.
    await page.getByTestId("agent-picker").first().selectOption("general");
    await page.getByTestId("approval-trust-reads").first().click();

    await page.getByTestId("composer-input").fill('CALL:read_file:{"path":"notes.txt"}');
    await page.getByTestId("send-button").click();

    // Live card: tool name, the args object, and the file contents in the result.
    const liveCard = page.getByTestId("tool-card").first();
    await expect(liveCard).toContainText("read_file");
    await expect(liveCard).toContainText("notes.txt");
    await expect(page.getByTestId("tool-result").first()).toContainText("hello from vault studio");

    // A session row now exists for the implicitly-created session.
    await expect(page.getByTestId("session-row")).toHaveCount(1);

    // Reload the browser (same server). The pane resets; reopen the session.
    await page.reload();
    await page.getByTestId("sidebar").waitFor({ state: "visible" });
    await page.getByTestId("session-row").first().click();

    // The reloaded card renders identically: name + args + result all present.
    const reloadedCard = page.getByTestId("tool-card").first();
    await expect(reloadedCard).toContainText("read_file");
    await expect(reloadedCard).toContainText("notes.txt");
    await expect(page.getByTestId("tool-result").first()).toContainText("hello from vault studio");
  });
});
