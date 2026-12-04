/**
 * e2e/wave2.spec.ts — wave 2 in the browser, against the fake-mail MCP
 * fixture (e2e/fixtures/mcp/fake-mail.mjs) and the mock provider:
 *   #3 the Morning brief view: create + run the template, Needs action /
 *      FYI with drafts, "Send to …" raises an approval card and writes
 *      nothing until Approve (also with YOLO on); Home shows a brief card;
 *   #4 the Home inbox: the fixture note's three typed rows, chips, dismiss
 *      and undo;
 *   #5 Vault Brain: projects, connections from the inventory, search.
 * Write calls are counted from the fake server's own log file.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { APIRequestContext } from "@playwright/test";
import { test, expect, appUrl, type ServerHandle } from "./fixtures";

const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const vaultFixture = path.join(fixturesDir, "vault");
const projectsFixture = path.join(vaultFixture, "Projects");

function headers(server: ServerHandle): Record<string, string> {
  return { "x-vault-token": server.token, "content-type": "application/json" };
}
function patchConfig(server: ServerHandle, patch: Record<string, unknown>): void {
  const file = path.join(server.home, "config.json");
  const cur = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  fs.writeFileSync(file, JSON.stringify({ ...cur, ...patch }));
}
function writeLog(server: ServerHandle): string {
  return path.join(server.root, "fake-mail-writes.log");
}
function writeCalls(server: ServerHandle): number {
  try {
    return fs.readFileSync(writeLog(server), "utf8").split("\n").filter((l) => l.trim() !== "").length;
  } catch {
    return 0;
  }
}

/** Config + restart, then add and enable the fake mail MCP exactly as Settings > MCP does. */
async function setUp(server: ServerHandle, request: APIRequestContext): Promise<void> {
  patchConfig(server, {
    workspaceRoots: [server.root, fixturesDir],
    vault: { root: vaultFixture },
    brief: {
      mail: { server: "fake-mail", tool: "list_messages" },
      slack: { server: "fake-mail", tool: "send_message", channel: "#team-updates" },
    },
    brain: { roots: [projectsFixture] },
  });
  fs.mkdirSync(path.join(server.home, "brain"), { recursive: true });
  fs.copyFileSync(path.join(fixturesDir, "brain", "inventory.json"), path.join(server.home, "brain", "inventory.json"));
  await server.restart();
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
  expect(created.status()).toBe(201);
  const enabled = await request.post(`${server.baseURL}/api/mcp/servers/fake-mail/enable`, { headers: headers(server), data: { enabled: true } });
  expect(enabled.status()).toBe(200);
}

test.describe("#3 Morning brief", () => {
  test("create + run from the Brief view; drafts; a send needs its approval card (0 writes until Approve)", async ({ page, server, request }) => {
    await setUp(server, request);
    await page.goto(appUrl(server, "intro=skip&view=brief"));
    await expect(page.getByTestId("brief-view")).toBeVisible();
    await expect(page.getByTestId("section-intro-brief")).toBeVisible();
    await expect(page.getByTestId("brief-empty")).toBeVisible();
    await page.getByTestId("brief-run").click();
    await expect(page.getByTestId("brief-needs").locator("li")).toHaveCount(3, { timeout: 15_000 });
    await expect(page.getByTestId("brief-meta")).toContainText("3 message(s)");

    const first = page.getByTestId("brief-needs").locator("li").first();
    const draft = first.locator("textarea");
    await expect(draft).not.toHaveValue("");
    await draft.fill("Thanks Sam, numbers coming this afternoon.");
    await first.getByRole("button", { name: /Send to #team-updates/ }).click();
    const card = page.getByTestId("brief-sends").locator("[data-testid^=brief-send-card-]");
    await expect(card).toHaveCount(1);
    await expect(card).toContainText("Thanks Sam, numbers coming this afternoon.");
    await expect(card).toContainText("#team-updates");
    await page.waitForTimeout(400);
    expect(writeCalls(server)).toBe(0);

    await card.getByTestId("brief-send-approve").click();
    await expect.poll(() => writeCalls(server), { timeout: 8000 }).toBe(1);
    await expect(first.locator("[data-testid^=brief-sent-]")).toContainText("Sent to #team-updates");
    await expect(page.getByTestId("brief-sends")).toHaveCount(0);

    // Home shows the brief card.
    await page.getByTestId("view-home").click();
    await expect(page.getByTestId("home-brief")).toContainText("need action");
    await page.getByTestId("home-brief-open").click();
    await expect(page.getByTestId("brief-view")).toBeVisible();
  });

  test("yolo cannot auto-send: with a YOLO grant on, Send still waits for Approve and writes nothing", async ({ page, server, request }) => {
    await setUp(server, request);
    const y = await request.post(`${server.baseURL}/api/yolo`, { headers: headers(server), data: { action: "activate", durationSec: 600 } });
    expect(((await y.json()) as { active: boolean }).active).toBe(true);
    await page.goto(appUrl(server, "intro=skip&view=brief"));
    await page.getByTestId("brief-run").click();
    await expect(page.getByTestId("brief-needs").locator("li")).toHaveCount(3, { timeout: 15_000 });
    await page.getByTestId("brief-needs").locator("li").first().getByRole("button", { name: /Send to/ }).click();
    const card = page.getByTestId("brief-sends").locator("[data-testid^=brief-send-card-]");
    await expect(card).toHaveCount(1);
    await page.waitForTimeout(800);
    expect(writeCalls(server)).toBe(0);
    await card.getByTestId("brief-send-deny").click();
    await expect(page.getByTestId("brief-sends")).toHaveCount(0);
    await page.waitForTimeout(300);
    expect(writeCalls(server)).toBe(0);
  });
});

test.describe("#4 Home inbox", () => {
  test("the note's email, Slack and task rows; chips filter; dismiss and undo survive a reload", async ({ page, server, request }) => {
    await setUp(server, request);
    await page.clock.setFixedTime(new Date("2026-10-09T09:00:00Z"));
    await page.goto(appUrl(server, "intro=skip"));
    const inbox = page.getByTestId("home-inbox");
    await expect(inbox.getByTestId("inbox-row")).toHaveCount(3);
    await expect(inbox).toContainText("Sam Example");
    await expect(inbox).toContainText("#team-updates");
    await expect(inbox).toContainText("due 2026-10-10");
    await inbox.getByTestId("inbox-chip-slack").click();
    await expect(inbox.getByTestId("inbox-row")).toHaveCount(1);
    await inbox.getByTestId("inbox-chip-all").click();

    await inbox.locator("[data-testid^=inbox-dismiss-email]").click();
    await expect(inbox.getByTestId("inbox-row")).toHaveCount(2);
    await page.reload();
    await expect(page.getByTestId("home-inbox").getByTestId("inbox-row")).toHaveCount(2);
    await page.getByTestId("inbox-show-dismissed").click();
    await page.locator("[data-testid^=inbox-undo-email]").click();
    await expect(page.getByTestId("home-inbox").getByTestId("inbox-row")).toHaveCount(3);
  });
});

test.describe("#5 Vault Brain", () => {
  test("projects, a connection from the inventory, and full-text search", async ({ page, server, request }) => {
    await setUp(server, request);
    await page.goto(appUrl(server, "intro=skip&view=brain"));
    await expect(page.getByTestId("brain-view")).toBeVisible();
    await expect(page.getByTestId("section-intro-brain")).toBeVisible();
    await expect(page.locator("[data-testid^=brain-project-]")).toHaveCount(2);
    await expect(page.getByTestId("brain-connections")).toContainText("Built on push");
    await page.getByTestId("brain-search-input").fill("pipeline");
    await page.getByTestId("brain-search-go").click();
    const hit = page.getByTestId("brain-hit").first();
    await expect(hit).toContainText("alpha-site/STATE.md");
    await expect(hit.locator("mark").first()).toHaveText(/pipeline/i);
    await page.getByTestId("brain-rebuild").click();
    await expect(page.locator("[data-testid^=brain-project-]")).toHaveCount(2);
  });
});

test.describe("wave 2 on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the Brief and Brain views fit 390 px with no sideways scroll", async ({ page, server, request }) => {
    await setUp(server, request);
    for (const view of ["brief", "brain", "home"] as const) {
      await page.goto(appUrl(server, `intro=skip&view=${view}`));
      await expect(page.getByTestId(`view-${view}`)).toHaveAttribute("aria-current", "page");
      const wide = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(wide, view).toBeLessThanOrEqual(390);
    }
  });
});
