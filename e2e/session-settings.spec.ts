/**
 * e2e/session-settings.spec.ts — round S1.
 *
 * A1: a session carries its own provider. Moving a session to another pane
 * makes that pane's model chip follow the session, and a send goes to
 * the session's provider (not the one the pane happened to show before).
 * A2: a chat error is saved with the session and is still shown after a page
 * reload and after switching away and back.
 */
import { test, expect, gotoApp } from "./fixtures";
import { pickModel } from "./pickers";

async function createSession(
  page: import("@playwright/test").Page,
  server: { baseURL: string; token: string },
  body: Record<string, unknown>,
): Promise<string> {
  const r = await page.request.post(`${server.baseURL}/api/sessions`, {
    headers: { "x-vault-token": server.token },
    data: body,
  });
  expect(r.ok()).toBe(true);
  return ((await r.json()) as { id: string }).id;
}

test.describe("S1: per-session provider and saved errors", () => {
  test("A1: the provider follows the session between panes and across a reload", async ({ page, server }) => {
    await createSession(page, server, { title: "Mock chat", provider: "mock", model: "mock-small" });
    await createSession(page, server, { title: "Anthropic chat", provider: "anthropic", model: "claude-x" });
    await gotoApp(page, server);
    await page.getByTestId("layout-2").click();
    const panes = page.getByTestId("chat-pane");
    await expect(panes).toHaveCount(2);
    const row = (title: string) => page.getByTestId("session-row").filter({ hasText: title });

    // Pane 1 opens the Anthropic chat: its model chip adopts the provider.
    // A pane is made active by a press on its header: the middle of an empty
    // pane holds its "Open Settings" button.
    const providerOf = (i: number) => panes.nth(i).getByTestId("model-picker");
    const activate = (i: number) => panes.nth(i).click({ position: { x: 12, y: 12 } });
    await activate(0);
    await row("Anthropic chat").click();
    await expect(providerOf(0)).toHaveAttribute("data-provider", "anthropic");

    // Pane 2 opens the Mock chat, then pane 2 is switched to the Anthropic chat:
    // its chip must move to anthropic too.
    await activate(1);
    await row("Mock chat").click();
    await expect(providerOf(1)).toHaveAttribute("data-provider", "mock");
    await row("Anthropic chat").click();
    await expect(providerOf(1)).toHaveAttribute("data-provider", "anthropic");
    // And back: the Mock chat brings mock with it, and a send goes to mock.
    await row("Mock chat").click();
    await expect(providerOf(1)).toHaveAttribute("data-provider", "mock");
    const sent = page.waitForRequest((r) => r.url().endsWith("/api/chat/send") && r.method() === "POST");
    await panes.nth(1).getByTestId("composer-input").fill("which provider?");
    await panes.nth(1).getByTestId("send-button").click();
    expect(((await sent).postDataJSON() as { provider?: string }).provider).toBe("mock");
    await expect(panes.nth(1).getByTestId("assistant-message")).toContainText("echo: which provider?");

    // A model pick in a pane is saved on the session it shows: switch the
    // Mock chat to anthropic in pane 2, reload, open it in pane 1. Anthropic
    // has no key here, so its list cannot load and the id is typed.
    await pickModel(panes.nth(1), "anthropic", "claude-x");
    await expect
      .poll(async () => {
        const list = await page.request.get(`${server.baseURL}/api/sessions`, { headers: { "x-vault-token": server.token } });
        const sessions = ((await list.json()) as { sessions: { title: string; provider?: string }[] }).sessions;
        return sessions.find((s) => s.title === "Mock chat")?.provider;
      })
      .toBe("anthropic");
    await gotoApp(page, server);
    await page.getByTestId("chat-pane").first().click({ position: { x: 12, y: 12 } });
    await row("Mock chat").click();
    await expect(page.getByTestId("chat-pane").first().getByTestId("model-picker")).toHaveAttribute("data-provider", "anthropic");
  });

  test("A1: + New session stores the pane's provider on the session", async ({ page, server }) => {
    await gotoApp(page, server);
    await pickModel(page, "anthropic", "claude-x");
    await page.getByTestId("new-session").click();
    await expect(page.getByTestId("session-row")).toHaveCount(1);
    const list = await page.request.get(`${server.baseURL}/api/sessions`, { headers: { "x-vault-token": server.token } });
    const sessions = ((await list.json()) as { sessions: { provider?: string }[] }).sessions;
    expect(sessions[0]?.provider).toBe("anthropic");
  });

  test("A2: a chat error is still shown after a reload and after switching sessions", async ({ page, server }) => {
    await createSession(page, server, { title: "Other chat", provider: "mock", model: "mock-small" });
    const errId = await createSession(page, server, { title: "Error chat", provider: "mock", model: "mock-small" });
    await gotoApp(page, server);
    const row = (title: string) => page.getByTestId("session-row").filter({ hasText: title });
    await row("Error chat").click();
    await page.getByTestId("composer-input").fill("MOCK_ERROR the backend said no");
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("error-item")).toContainText("the backend said no");

    // Switch away and back: the saved error is rendered from the session file.
    await row("Other chat").click();
    await expect(page.getByTestId("error-item")).toHaveCount(0);
    await row("Error chat").click();
    await expect(page.getByTestId("error-item")).toContainText("the backend said no");

    // Full page reload.
    await gotoApp(page, server);
    await row("Error chat").click();
    await expect(page.getByTestId("user-message")).toHaveText("MOCK_ERROR the backend said no");
    await expect(page.getByTestId("error-item")).toContainText("the backend said no");

    // The saved error is part of the record but never fed back to the model:
    // the next turn still echoes normally.
    await page.getByTestId("composer-input").fill("after the error");
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("assistant-message")).toContainText("echo: after the error");
    const rec = await page.request.get(`${server.baseURL}/api/sessions/${errId}`, { headers: { "x-vault-token": server.token } });
    const roles = ((await rec.json()) as { turns: { message: { role: string } }[] }).turns.map((t) => t.message.role);
    expect(roles).toEqual(["user", "error", "user", "assistant"]);
  });
});
