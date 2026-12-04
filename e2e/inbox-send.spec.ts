/**
 * e2e/inbox-send.spec.ts — the optional email send, end to end in the browser,
 * against the fake-mail MCP fixture (e2e/fixtures/mcp/fake-mail.mjs):
 *   - Sending is off until a send tool is saved in Inbox → Messages → Set up;
 *   - "Ask to send" only raises an approval card (0 writes);
 *   - Deny sends nothing and leaves the draft local;
 *   - Approve calls the send tool exactly once with the shown values, the draft
 *     reads "sent to …" and can not be sent again.
 * Write calls are counted from the fake server's own log file.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { APIRequestContext } from "@playwright/test";
import { test, expect, appUrl, type ServerHandle } from "./fixtures";

const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

function headers(server: ServerHandle): Record<string, string> {
  return { "x-vault-token": server.token, "content-type": "application/json" };
}
function writeLog(server: ServerHandle): string {
  return path.join(server.root, "fake-mail-send.log");
}
function writes(server: ServerHandle): { name: string; args: Record<string, unknown> }[] {
  try {
    return fs.readFileSync(writeLog(server), "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as { name: string; args: Record<string, unknown> });
  } catch {
    return [];
  }
}

/** Add and enable the fake mail MCP exactly as Settings > MCP does, then save one read source. */
async function setUp(server: ServerHandle, request: APIRequestContext): Promise<void> {
  const created = await request.post(`${server.baseURL}/api/mcp/servers`, {
    headers: headers(server),
    data: {
      id: "fake-mail",
      name: "Fake mail",
      transport: "stdio",
      command: process.execPath,
      args: [path.join(fixturesDir, "mcp", "fake-mail.mjs")],
      env: { FAKE_MAIL_FILE: path.join(fixturesDir, "mail", "messages.json"), FAKE_MAIL_LOG: writeLog(server) },
    },
  });
  expect([201, 409]).toContain(created.status());
  const enabled = await request.post(`${server.baseURL}/api/mcp/servers/fake-mail/enable`, { headers: headers(server), data: { enabled: true } });
  expect(enabled.status()).toBe(200);
  const sources = await request.put(`${server.baseURL}/api/communications/sources`, {
    headers: headers(server),
    data: { sources: [{ id: "work-mail", kind: "email", label: "Work mail", server: "fake-mail", tool: "list_messages" }] },
  });
  expect(sources.status()).toBe(200);
}

test("Inbox send: off by default; deny sends nothing; approve sends exactly once", async ({ page, server, request }) => {
  await setUp(server, request);
  await page.goto(appUrl(server, "intro=skip&view=inbox"));
  await page.getByTestId("inbox-tab-messages").click();

  // Read the fake inbox and save a local draft. With no send tool there is no send control.
  await page.getByTestId("inbox-read").click();
  await expect(page.getByTestId("inbox-item")).toHaveCount(3, { timeout: 15_000 });
  await page.getByTestId("inbox-item").first().getByTestId("inbox-draft-open").click();
  await page.getByTestId("inbox-draft-box").locator("textarea").fill("Numbers coming this afternoon.");
  await page.getByTestId("inbox-draft-save").click();
  const row = page.getByTestId("inbox-drafts").locator("li").first();
  await expect(row.getByTestId("inbox-draft-state")).toContainText("local, not sent");
  await expect(page.getByTestId("inbox-draft-send")).toHaveCount(0);

  // Save the send tool in the setup panel (the fake tool takes {channel, text}; no subject).
  await page.getByTestId("inbox-setup-toggle").click();
  await expect(page.getByTestId("inbox-outbox-state")).toContainText("Not ready");
  await page.getByTestId("inbox-outbox-server").fill("fake-mail");
  await page.getByTestId("inbox-outbox-tool").fill("send_message");
  await page.getByTestId("inbox-outbox-toArg").fill("channel");
  await page.getByTestId("inbox-outbox-subjectArg").fill("");
  await page.getByTestId("inbox-outbox-bodyArg").fill("text");
  await page.getByTestId("inbox-outbox-save").click();
  await expect(page.getByTestId("inbox-outbox-state")).toContainText("Ready");

  // Ask to send: a card with every value, and nothing written.
  await row.getByTestId("inbox-draft-to").fill("sam@example.com");
  await row.getByTestId("inbox-draft-send").click();
  const card = page.getByTestId("inbox-send-card");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("send_message");
  await expect(card).toContainText("sam@example.com");
  await expect(card).toContainText("Numbers coming this afternoon.");
  await expect(row.getByTestId("inbox-draft-state")).toContainText("waiting for your approval");
  await page.waitForTimeout(500);
  expect(writes(server)).toHaveLength(0);

  // Deny: the card goes, nothing is written, the draft stays local.
  await card.getByTestId("inbox-send-deny").click();
  await expect(card).toHaveCount(0);
  await expect(row.getByTestId("inbox-draft-state")).toContainText("local, not sent");
  await page.waitForTimeout(500);
  expect(writes(server)).toHaveLength(0);

  // Ask again and approve: exactly one call, with the values the card showed.
  await row.getByTestId("inbox-draft-to").fill("sam@example.com");
  await row.getByTestId("inbox-draft-send").click();
  await expect(card).toHaveCount(1);
  await card.getByTestId("inbox-send-approve").click();
  await expect.poll(() => writes(server).length, { timeout: 8000 }).toBe(1);
  expect(writes(server)[0]).toMatchObject({ name: "send_message", args: { channel: "sam@example.com", text: "Numbers coming this afternoon." } });
  await expect(row.getByTestId("inbox-draft-state")).toContainText("sent to sam@example.com");
  await expect(card).toHaveCount(0);

  // A sent draft offers no second send, and a direct request is refused.
  await expect(row.getByTestId("inbox-draft-send")).toHaveCount(0);
  const drafts = (await (await request.get(`${server.baseURL}/api/communications/drafts`, { headers: headers(server) })).json()) as { drafts: { id: string }[] };
  const again = await request.post(`${server.baseURL}/api/communications/drafts/${drafts.drafts[0]!.id}/send`, { headers: headers(server), data: { to: "sam@example.com" } });
  expect(again.status()).toBe(409);
  await page.waitForTimeout(500);
  expect(writes(server)).toHaveLength(1);
});
