import { test, expect, gotoApp, appUrl } from "./fixtures";

// A plain browser context has no stored menu choice, so it gets Simple view (what a new user sees).
test.describe("chat in Simple view", () => {
  test("says chat, hides the pane furniture, and typing with no chat open creates the chat", async ({ browser, server }) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(appUrl(server));
    const sidebar = page.getByTestId("sidebar");
    await expect(sidebar).toBeVisible();
    await expect(page.getByTestId("new-session")).toHaveText("+ New chat");
    await expect(page.getByTestId("chats-empty")).toHaveText("No chats yet. Press New chat.");
    const empty = page.getByTestId("empty-transcript");
    await expect(empty).toContainText("No chat open");
    await expect(empty).toContainText("Type a message below to start one.");
    // The one tip a new user needs stays; the slash-command and palette tips do not.
    await expect(page.getByTestId("empty-tips").locator("li")).toHaveCount(1);
    await expect(page.getByTestId("empty-tips")).toContainText("sends");
    // Nothing a user reads on the page says "session".
    await expect(page.getByTestId("chat-view")).not.toContainText(/session/i);

    // One pane: no "Empty pane" row, no "active" chip, no pane switcher, no banner.
    await expect(page.getByTestId("pane-head")).toHaveCount(0);
    await expect(page.getByTestId("pane-active-chip")).toHaveCount(0);
    await expect(page.getByTestId("layout-picker")).toHaveCount(0);
    await expect(page.getByTestId("section-intro-chat")).toHaveCount(0);

    // A new user can type at once: the first message creates the chat.
    const input = page.getByTestId("composer-input");
    await expect(input).toHaveAttribute("placeholder", "Message your AI. Enter sends.");
    await expect(input).toBeEditable();
    await input.fill("hello from a new user");
    await input.press("Enter");
    await expect(page.getByTestId("user-message")).toHaveText("hello from a new user");
    await expect(page.getByTestId("assistant-message")).toContainText("echo: hello from a new user");
    await expect(page.getByTestId("session-row")).toHaveCount(1);
    await expect(page.getByTestId("chats-empty")).toHaveCount(0);
    // The pane now names its chat, still with no "active" chip.
    await expect(page.getByTestId("pane-head")).toBeVisible();
    await expect(page.getByTestId("pane-active-chip")).toHaveCount(0);
    await expect(page.getByTestId("end-session-button")).toHaveText("End chat");
    // The "tab 1" chip and the Deck button are for Show all tools.
    await expect(page.getByTestId("pane-tab-chip")).toHaveCount(0);
    await expect(page.getByTestId("deck-toggle")).toHaveCount(0);
    await page.getByTestId("nav-show-all").click();
    await expect(page.getByTestId("pane-tab-chip")).toHaveText("tab 1");
    await expect(page.getByTestId("deck-toggle")).toBeVisible();
    await ctx.close();
  });

  test("Show all tools keeps the pane switcher, the active chip and the long hint", async ({ page, server }) => {
    await gotoApp(page, server);
    await expect(page.getByTestId("layout-picker")).toBeVisible();
    await expect(page.getByTestId("pane-head")).toContainText("Empty pane");
    await expect(page.getByTestId("pane-active-chip")).toBeVisible();
    await expect(page.getByTestId("empty-tips").locator("li")).toHaveCount(3);
    await expect(page.getByTestId("section-intro-chat")).toHaveText(/Chat with your AI\. Each pane is a separate chat\./);
    await expect(page.getByTestId("composer-input")).toHaveAttribute("placeholder", /Shift\+Enter for newline/);
  });
});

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
