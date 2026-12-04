import { test, expect, gotoApp } from "./fixtures";

/**
 * Review round 2 — the tab's single multiplexed EventSource must survive the
 * server going away and coming back on the SAME origin.
 *
 * Fix 1: server-side subscriptions do not survive a restart (or the server's
 * 60s grace GC of a disconnected stream). EventSource auto-reconnects, but the
 * restarted server knows nothing about the tab's subscriptions, so without a
 * re-subscribe on every `open` the next reply is silently never delivered.
 *
 * Fix 2: a reply produced while the tab was disconnected cannot be replayed by
 * a server that lost the stream's buffer; the server sends `resync` and the
 * client reloads the transcript from the API, so the missed reply still shows.
 */

interface Turn {
  message: { role: string; content: string };
}

async function apiJson<T>(baseURL: string, token: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${baseURL}${path}`, {
    ...init,
    headers: { "x-vault-token": token, "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  return (await res.json()) as T;
}

test.describe("SSE stream across a server restart", () => {
  test("re-subscribes on reconnect, so a reply after a restart still arrives", async ({ page, server }) => {
    await gotoApp(page, server);

    await page.getByTestId("composer-input").fill("before restart");
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("assistant-message").last()).toContainText("echo: before restart");

    // The EventSource reconnects by itself once the server is back; the fix is
    // that its `open` re-POSTs /chat/subscribe. Without it this never happens.
    const resubscribed = page.waitForResponse(
      (r) => r.url().includes("/api/chat/subscribe") && r.request().method() === "POST" && r.status() === 200,
      { timeout: 30_000 },
    );
    await server.restart({ samePort: true });
    await resubscribed;

    await page.getByTestId("composer-input").fill("after restart");
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("assistant-message").last()).toContainText("echo: after restart", { timeout: 15_000 });
  });

  test("a reply produced while the tab was disconnected appears after resync", async ({ page, server }) => {
    await gotoApp(page, server);

    await page.getByTestId("composer-input").fill("first");
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("assistant-message").last()).toContainText("echo: first");

    const { sessions } = await apiJson<{ sessions: { id: string }[] }>(server.baseURL, server.token, "/api/sessions");
    const sessionId = sessions[0]!.id;

    // Hold the tab's stream down across the restart: every reconnect attempt is
    // refused (a network error, so EventSource keeps retrying).
    await page.route("**/api/chat/stream**", (route) => route.abort());
    await server.restart({ samePort: true });

    // While the tab cannot connect, a turn completes server-side and is persisted.
    await apiJson(server.baseURL, server.token, "/api/chat/send", {
      method: "POST",
      body: JSON.stringify({ session: sessionId, content: "while away", agent: "general", provider: "mock", model: "mock-small" }),
    });
    await expect
      .poll(
        async () => {
          const rec = await apiJson<{ turns: Turn[] }>(server.baseURL, server.token, `/api/sessions/${sessionId}`);
          return rec.turns.some((t) => t.message.role === "assistant" && t.message.content.includes("echo: while away"));
        },
        { timeout: 10_000 },
      )
      .toBe(true);

    // Let the stream reconnect. The restarted server has no buffer for this
    // stream, so it answers the reconnect's Last-Event-ID with `resync` and the
    // client reloads the transcript — the reply missed while away shows up.
    await page.unroute("**/api/chat/stream**");
    await expect(page.getByTestId("assistant-message").last()).toContainText("echo: while away", { timeout: 20_000 });
  });
});
