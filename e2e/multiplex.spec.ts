import { test, expect, gotoApp } from "./fixtures";

/**
 * BUG 2: with one EventSource per session, a browser hit its 6-connections-
 * per-origin cap once ~6 sessions were open, so replies in a later pane never
 * arrived. With the multiplexed single-stream transport, opening many sessions
 * uses ONE connection, so the 8th session still streams its reply.
 */
test.describe("many sessions over one multiplexed stream", () => {
  test("opening 8 sessions still delivers a reply in the 8th", async ({ page, server }) => {
    await gotoApp(page, server);

    // Open eight sessions in the single pane. Each would have opened its own
    // EventSource under the old transport; here they share one tab stream.
    for (let i = 1; i <= 8; i++) {
      await page.getByTestId("new-session").click();
      await expect(page.getByTestId("session-row")).toHaveCount(i);
    }

    // The 8th session is the one open in the pane. Sending must still stream a
    // reply (it would stall past the 6-connection cap on the old code).
    await page.getByTestId("composer-input").fill("eighth session hello");
    await page.getByTestId("send-button").click();

    await expect(page.getByTestId("user-message").last()).toHaveText("eighth session hello");
    await expect(page.getByTestId("assistant-message").last()).toContainText("echo: eighth session hello");
  });
});
