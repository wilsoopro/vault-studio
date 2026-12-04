import { test, expect, gotoApp } from "./fixtures";

test.describe("chat", () => {
  test("sends a message and streams the echo reply", async ({ page, server }) => {
    await gotoApp(page, server);
    await page.getByTestId("composer-input").fill("hello there");
    await page.getByTestId("send-button").click();

    await expect(page.getByTestId("user-message")).toHaveText("hello there");
    await expect(page.getByTestId("assistant-message")).toContainText("echo: hello there");
    // Per-turn token usage badge appears.
    await expect(page.getByTestId("token-badge")).toBeVisible();
  });

  test("a tool call shows a collapsible tool card and an approval card; approving runs it", async ({ page, server }) => {
    await gotoApp(page, server);
    // The mock scripts a tool call from a `CALL:<tool>:<json>` user message.
    await page.getByTestId("composer-input").fill('CALL:todo:{"action":"add","text":"ship it"}');
    await page.getByTestId("send-button").click();

    // Tool card for the scripted call.
    await expect(page.getByTestId("tool-card")).toBeVisible();
    // In 'ask' mode the call needs human approval.
    const approval = page.getByTestId("approval-card");
    await expect(approval).toBeVisible();
    await approval.getByTestId("approve").click();

    // The tool runs and the result ("added (#1)") comes back, then the model
    // produces its final answer referencing the tool result.
    await expect(page.getByTestId("tool-result")).toContainText("added (#1)");
    await expect(page.getByTestId("assistant-message").last()).toContainText("added (#1)");
  });

  test("deny on an approval card blocks the tool", async ({ page, server }) => {
    await gotoApp(page, server);
    await page.getByTestId("composer-input").fill('CALL:todo:{"action":"add","text":"nope"}');
    await page.getByTestId("send-button").click();
    await page.getByTestId("approval-card").getByTestId("deny").click();
    await expect(page.getByTestId("tool-result")).toContainText("denied by user");
  });

  test("End session button posts to the session-end API", async ({ page, server }) => {
    await gotoApp(page, server);
    // No session yet, so the header button is absent.
    await expect(page.getByTestId("end-session-button")).toHaveCount(0);

    // Sending a message creates the pane's session; the button then appears.
    await page.getByTestId("composer-input").fill("hello");
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("assistant-message")).toContainText("echo: hello");

    const endButton = page.getByTestId("end-session-button");
    await expect(endButton).toBeVisible();

    // Clicking it must POST to /api/sessions/:id/end for the pane's session.
    const endResponse = page.waitForResponse(
      (res) => /\/api\/sessions\/[^/]+\/end$/.test(res.url()) && res.request().method() === "POST",
    );
    await endButton.click();
    expect((await endResponse).status()).toBe(200);
  });
});
