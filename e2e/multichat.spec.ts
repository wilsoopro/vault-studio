import { test, expect, gotoApp } from "./fixtures";

/**
 * Overhaul G: multi-chat tabs. Three chats are open at once; a reply keeps
 * streaming in a tab no pane shows, finishes there and leaves an unread dot;
 * closing a tab mid-reply stops following it but keeps the session.
 *
 * The mock provider answers an echo at once, so a run is held "in flight" with
 * a scripted tool call waiting for approval (`ask` mode). The approval is then
 * granted over the API while ANOTHER tab is shown, so the run finishes in the
 * background. The mock reuses one tool-call id, so only one approval is
 * pending at a time.
 */
test.describe("multi-chat tabs", () => {
  test("three tabs: background runs finish with unread dots, close stops one, reload restores", async ({ page, server, request }) => {
    const approve = async () => {
      const res = await request.post(`${server.baseURL}/api/approvals/mock-call-1`, {
        headers: { "x-vault-token": server.token },
        data: { decision: "approve" },
      });
      expect(res.status()).toBe(200);
    };
    await gotoApp(page, server);
    const tabs = page.getByTestId("chat-tab");
    const tab = (n: number) => tabs.nth(n - 1);
    await expect(page.getByTestId("tab-strip")).toBeVisible();
    await expect(tabs).toHaveCount(0);

    // Tab 1: a run held in flight (tool call waiting for approval).
    await page.getByTestId("composer-input").fill('CALL:todo:{"action":"add","text":"one"}');
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("approval-card")).toBeVisible();
    await expect(tabs).toHaveCount(1);
    await expect(tab(1)).toHaveAttribute("data-streaming", "true");
    await expect(tab(1).getByTestId("chat-tab-engine")).toHaveText("Demo AI");
    await expect(page.getByTestId("pane-tab-chip")).toHaveText("tab 1");

    // Tab 2 (+): a full reply while tab 1's run is still in flight.
    await page.getByTestId("chat-tab-new").click();
    await expect(tabs).toHaveCount(2);
    await expect(tab(2)).toHaveAttribute("data-active", "true");
    await expect(tab(1)).toHaveAttribute("data-streaming", "true");
    await page.getByTestId("composer-input").fill("hello two");
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("assistant-message")).toContainText("echo: hello two");
    await expect(tab(1).getByTestId("chat-tab-spinner")).toBeVisible();

    // Tab 3 (Alt+Shift+T). Tab 1's run finishes in the background: dot.
    await page.keyboard.press("Alt+Shift+T");
    await expect(tabs).toHaveCount(3);
    await expect(tab(3).getByRole("tab")).toHaveAttribute("aria-selected", "true");
    await expect(tab(3)).toHaveAttribute("data-active", "true");
    await approve();
    await expect(tab(1)).toHaveAttribute("data-streaming", "false");
    await expect(tab(1).getByTestId("chat-tab-unread")).toBeVisible();

    // Tab 2: another held run, then Alt+Shift+3 back to tab 3 and approve.
    await page.keyboard.press("Alt+Shift+2");
    await expect(tab(2)).toHaveAttribute("data-active", "true");
    await page.getByTestId("composer-input").fill('CALL:todo:{"action":"add","text":"two"}');
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("approval-card")).toBeVisible();
    await page.keyboard.press("Alt+Shift+3");
    await expect(tab(3)).toHaveAttribute("data-active", "true");
    await approve();
    await expect(tab(2)).toHaveAttribute("data-streaming", "false");
    await expect(tab(2).getByTestId("chat-tab-unread")).toBeVisible();
    await expect(page.getByTestId("chat-tab-unread")).toHaveCount(2);

    // Both finished: opening tab 1 shows the result and clears its dot.
    await tab(1).getByRole("tab").click();
    await expect(page.getByTestId("tool-result")).toContainText("added (#");
    await expect(page.getByTestId("assistant-message").last()).toContainText("added (#");
    await expect(tab(1).getByTestId("chat-tab-unread")).toHaveCount(0);

    // Close tab 3 while its run is in flight: it stops (no spinner, tab gone),
    // the pane falls back to a neighbour, and the session is kept.
    await page.keyboard.press("Alt+Shift+3");
    await page.getByTestId("composer-input").fill('CALL:todo:{"action":"add","text":"three"}');
    await page.getByTestId("send-button").click();
    await expect(tab(3)).toHaveAttribute("data-streaming", "true");
    await tab(3).getByTestId("chat-tab-close").click();
    await expect(tabs).toHaveCount(2);
    await expect(page.getByTestId("chat-tab-spinner")).toHaveCount(0);
    await expect(page.getByTestId("approval-card")).toHaveCount(0);
    await expect(page.getByTestId("session-row")).toHaveCount(3);

    // Keyboard reorder: Shift+ArrowLeft moves the focused tab left.
    const second = await tab(2).getAttribute("data-session-id");
    await tab(2).getByRole("tab").focus();
    await page.keyboard.press("Shift+ArrowLeft");
    await expect(tab(1)).toHaveAttribute("data-session-id", second!);

    // A reload reopens the same tabs in the same order.
    const order = await tabs.evaluateAll((els) => els.map((e) => e.getAttribute("data-session-id")));
    await page.reload();
    await page.getByTestId("sidebar").waitFor({ state: "visible" });
    await expect(tabs).toHaveCount(2);
    expect(await tabs.evaluateAll((els) => els.map((e) => e.getAttribute("data-session-id")))).toEqual(order);

    // Alt+Shift+W closes the active tab; the view-switch Alt+digit still works.
    await page.keyboard.press("Alt+Shift+W");
    await expect(tabs).toHaveCount(1);
    await page.keyboard.press("Alt+3");
    await expect(page.getByTestId("command-centre-view")).toBeVisible();
  });
});
