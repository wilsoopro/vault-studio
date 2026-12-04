import { test, expect, gotoApp } from "./fixtures";

test.describe("session persistence", () => {
  test("a session and its messages survive a server restart", async ({ page, server }) => {
    await gotoApp(page, server);

    // Create a session implicitly by sending, then rename it so we can find it.
    await page.getByTestId("composer-input").fill("remember me");
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("user-message")).toHaveText("remember me");
    await expect(page.getByTestId("assistant-message")).toContainText("echo: remember me");

    // A session row now exists in the sidebar.
    await expect(page.getByTestId("session-row")).toHaveCount(1);

    // Restart the server against the SAME data home.
    const next = await server.restart();
    await gotoApp(page, next);

    // The session is still listed after restart.
    const row = page.getByTestId("session-row");
    await expect(row).toHaveCount(1);
    // Open it and confirm the persisted user turn replays.
    await row.first().click();
    await expect(page.getByTestId("user-message")).toHaveText("remember me");
  });
});
