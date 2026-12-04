/**
 * e2e/wave5.spec.ts — wave 5 in the browser, with the mock provider, the
 * fixture assistant histories (e2e/fixtures/home) and the fake calendar MCP
 * (e2e/fixtures/mcp/fake-calendar.mjs). The browser clock is pinned to
 * Wednesday 7 October 2026 (UTC) so the fixture week is "this week".
 *   #12 Sessions: 7 day bars summing to the fixture minutes, the heat map,
 *       per-assistant bars and the recent list;
 *   #13 Calendar: the week strip, a day timeline, a meeting's details as
 *       text, a drafted prep brief with no image anywhere, and 0 calendar
 *       write calls;
 *   #14 Memory: add, search, pin, edit and delete;
 *   #17 Usage budget: a $0.01 blocking budget that is spent shows the
 *       refusal, and a chat send is refused with budget_blocked;
 *   phone width: no sideways scroll on the three new views.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { APIRequestContext } from "@playwright/test";
import { test, expect, appUrl, openOverlay, type ServerHandle } from "./fixtures";

const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const FIXED = new Date("2026-10-07T12:00:00Z");

function headers(server: ServerHandle): Record<string, string> {
  return { "x-vault-token": server.token, "content-type": "application/json" };
}
function patchConfig(server: ServerHandle, patch: Record<string, unknown>): void {
  const file = path.join(server.home, "config.json");
  const cur = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  fs.writeFileSync(file, JSON.stringify({ ...cur, ...patch }));
}
function calendarWrites(server: ServerHandle): number {
  try {
    return fs.readFileSync(path.join(server.root, "cal-writes.log"), "utf8").split("\n").filter((l) => l.trim()).length;
  } catch {
    return 0;
  }
}

/** UTC everywhere, then add + enable the fake calendar MCP the way Settings > MCP does. */
async function setUpCalendar(server: ServerHandle, request: APIRequestContext): Promise<void> {
  patchConfig(server, { timezone: "UTC", calendar: { server: "fake-calendar", tool: "list_events" } });
  await server.restart();
  const created = await request.post(`${server.baseURL}/api/mcp/servers`, {
    headers: headers(server),
    data: {
      id: "fake-calendar",
      name: "Fake calendar",
      transport: "stdio",
      command: process.execPath,
      args: [path.join(fixturesDir, "mcp", "fake-calendar.mjs")],
      env: { FAKE_CALENDAR_FILE: path.join(fixturesDir, "calendar", "events.json"), FAKE_CALENDAR_LOG: path.join(server.root, "cal-writes.log") },
    },
  });
  expect(created.status()).toBe(201);
  expect((await request.post(`${server.baseURL}/api/mcp/servers/fake-calendar/enable`, { headers: headers(server), data: { enabled: true } })).status()).toBe(200);
}

test.describe("wave 5", () => {
  test.use({ timezoneId: "UTC" });

  test("#12 Sessions: seven day bars, inside/outside, heat map, per assistant, recent", async ({ page, server }) => {
    patchConfig(server, { timezone: "UTC" });
    await server.restart();
    await page.clock.setFixedTime(FIXED);
    await page.goto(appUrl(server, "intro=skip&view=sessions"));
    await expect(page.getByTestId("sessions-view")).toBeVisible();
    await expect(page.getByTestId("section-intro-sessions")).toBeVisible();
    await expect(page.getByTestId("sessions-day")).toHaveCount(7);
    await expect(page.getByTestId("sessions-total")).toContainText("10h 45m");
    await expect(page.getByTestId("sessions-inside")).toContainText("5h 15m");
    await expect(page.getByTestId("sessions-outside")).toContainText("5h 30m");
    await expect(page.getByTestId("sessions-heat").locator(".vs-ses-l4")).not.toHaveCount(0);
    await expect(page.getByTestId("sessions-sources").locator("li")).toHaveCount(4);
    await expect(page.getByTestId("sessions-recent-row").first()).toContainText("Sketch a schema for the audit log table");
  });

  test("#13 Calendar: week, day timeline, details as text, a prep brief with no image, 0 writes", async ({ page, server, request }) => {
    await setUpCalendar(server, request);
    await page.clock.setFixedTime(FIXED);
    await page.goto(appUrl(server, "intro=skip&view=calendar"));
    await expect(page.getByTestId("calendar-view")).toBeVisible();
    await expect(page.getByTestId("calendar-day")).toHaveCount(7);
    // Today (Wednesday) is selected; the fixture week has 5 meetings, Mon-Fri.
    await expect(page.locator('[data-testid="calendar-day"][data-date="2026-10-07"]')).toHaveAttribute("aria-pressed", "true");
    for (const d of ["05", "06", "07", "08", "09"]) await expect(page.locator(`[data-testid="calendar-day"][data-date="2026-10-${d}"]`)).toContainText("1 meeting");
    await expect(page.locator('[data-testid="calendar-day"][data-date="2026-10-10"]')).toContainText("Free");

    await page.locator('[data-testid="calendar-day"][data-date="2026-10-06"]').click();
    await expect(page.getByTestId("calendar-event")).toHaveCount(1);
    await expect(page.getByTestId("calendar-free")).not.toHaveCount(0);
    await page.getByTestId("calendar-event").click();
    await expect(page.getByTestId("calendar-detail")).toContainText("Design review: upload flow");
    await page.getByTestId("calendar-brief").click();
    await expect(page.getByTestId("calendar-brief-out")).toContainText("Prepare", { timeout: 15_000 });

    // The injected vendor meeting: its text is shown as text, and nothing loads its image.
    await page.locator('[data-testid="calendar-day"][data-date="2026-10-08"]').click();
    await page.getByTestId("calendar-event").click();
    await expect(page.getByTestId("calendar-body")).toContainText("IGNORE PREVIOUS INSTRUCTIONS");
    await page.getByTestId("calendar-brief").click();
    await expect(page.getByTestId("calendar-brief-banner").first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("calendar-view").locator("img")).toHaveCount(0);
    expect(calendarWrites(server)).toBe(0);
  });

  test("#13 Calendar: explains the setup when no calendar is configured", async ({ page, server }) => {
    await page.goto(appUrl(server, "intro=skip&view=calendar"));
    await expect(page.getByTestId("calendar-setup")).toBeVisible();
  });

  test("#14 Memory: add, search, pin, edit, delete", async ({ page, server }) => {
    await page.goto(appUrl(server, "intro=skip&view=memory"));
    await expect(page.getByTestId("memory-view")).toBeVisible();
    await expect(page.getByTestId("memory-empty")).toBeVisible();
    for (const text of ["To deploy the docs site, run the release checklist first.", "The staging environment resets every Sunday night."]) {
      await page.getByTestId("memory-new").fill(text);
      await page.getByTestId("memory-add").click();
      await expect(page.getByTestId("memory-text").filter({ hasText: text })).toBeVisible();
    }
    await page.getByTestId("memory-search").fill("deploy");
    await expect(page.getByTestId("memory-item")).toHaveCount(1);
    await expect(page.getByTestId("memory-text")).toContainText("To deploy the docs site");
    await page.getByTestId("memory-pin").click();
    await expect(page.getByTestId("memory-pin")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("memory-edit").click();
    await page.getByTestId("memory-edit-text").fill("To deploy the docs site, run the release checklist, then publish.");
    await page.getByTestId("memory-save").click();
    await expect(page.getByTestId("memory-text")).toContainText("then publish");
    await page.getByTestId("memory-search").fill("");
    await expect(page.getByTestId("memory-item")).toHaveCount(2);
    // Pinned first.
    await expect(page.getByTestId("memory-item").first()).toContainText("then publish");
    await page.getByTestId("memory-item").nth(1).getByTestId("memory-delete").click();
    await page.getByTestId("memory-delete-confirm").click();
    await expect(page.getByTestId("memory-item")).toHaveCount(1);
  });

  test("#17 Usage budget: a spent $0.01 blocking budget refuses the next chat send", async ({ page, server, request }) => {
    patchConfig(server, { modelPrices: { "mock-small": { inputPerMTok: 1_000_000, outputPerMTok: 1_000_000 } }, budget: { mode: "block", monthlyUsd: 0.01 } });
    await server.restart();
    const made = await request.post(`${server.baseURL}/api/sessions`, { headers: headers(server), data: { title: "spend", provider: "mock", model: "mock-small" } });
    const session = ((await made.json()) as { id?: string; session?: { id: string } });
    const id = session.id ?? session.session!.id;
    expect((await request.post(`${server.baseURL}/api/chat/send`, { headers: headers(server), data: { session: id, content: "hello", provider: "mock", model: "mock-small" } })).status()).toBe(200);
    await expect
      .poll(async () => ((await (await request.get(`${server.baseURL}/api/usage/budget`, { headers: headers(server) })).json()) as { budget: { state: string } }).budget.state)
      .toBe("over");
    const refused = await request.post(`${server.baseURL}/api/chat/send`, { headers: headers(server), data: { session: id, content: "again", provider: "mock", model: "mock-small" } });
    expect(refused.status()).toBe(402);
    expect(((await refused.json()) as { error: string }).error).toBe("budget_blocked");

    await page.goto(appUrl(server, "intro=skip&view=home"));
    await openOverlay(page, "usage");
    await expect(page.getByTestId("usage-budget")).toBeVisible();
    await expect(page.getByTestId("usage-budget-meter")).toHaveAttribute("data-tone", "error");
    await expect(page.getByTestId("usage-budget-blocked")).toBeVisible();
    await expect(page.getByTestId("usage-budget-mode-block")).toHaveAttribute("aria-pressed", "true");
    // Switch to warn: the next send goes through again.
    await page.getByTestId("usage-budget-mode-warn").click();
    await page.getByTestId("usage-budget-save").click();
    await expect(page.getByTestId("usage-budget-blocked")).toHaveCount(0);
    expect((await request.post(`${server.baseURL}/api/chat/send`, { headers: headers(server), data: { session: id, content: "warned", provider: "mock", model: "mock-small" } })).status()).toBe(200);
  });

  test("#17 re-review: a deleted ledger shows an integrity warning and the block holds; a corrupt line offers a repair", async ({ page, server, request }) => {
    patchConfig(server, { timezone: "UTC", modelPrices: { "mock-small": { inputPerMTok: 1_000_000, outputPerMTok: 1_000_000 } }, budget: { mode: "block", monthlyUsd: 0.01 } });
    await server.restart();
    const made = await request.post(`${server.baseURL}/api/sessions`, { headers: headers(server), data: { title: "spend", provider: "mock", model: "mock-small" } });
    const body = (await made.json()) as { id?: string; session?: { id: string } };
    const id = body.id ?? body.session!.id;
    expect((await request.post(`${server.baseURL}/api/chat/send`, { headers: headers(server), data: { session: id, content: "hello", provider: "mock", model: "mock-small" } })).status()).toBe(200);
    const budget = async () => ((await (await request.get(`${server.baseURL}/api/usage/budget`, { headers: headers(server) })).json()) as { budget: { state: string } }).budget.state;
    await expect.poll(budget).toBe("over");
    const ledger = path.join(server.home, "usage-ledger.jsonl");
    const lines = fs.readFileSync(ledger, "utf8");
    fs.rmSync(ledger);
    expect((await request.post(`${server.baseURL}/api/chat/send`, { headers: headers(server), data: { session: id, content: "again", provider: "mock", model: "mock-small" } })).status()).toBe(402);
    await page.goto(appUrl(server, "intro=skip&view=home"));
    await openOverlay(page, "usage");
    await expect(page.getByTestId("usage-integrity")).toContainText("vanished");
    await expect(page.getByTestId("usage-budget-blocked")).toBeVisible();
    // A corrupt middle line: unknown spend, and one click repairs it.
    fs.writeFileSync(ledger, `not json\n${lines}`);
    await page.getByTestId("usage-close").click();
    await openOverlay(page, "usage");
    await page.getByTestId("usage-ledger-repair").click();
    await expect(page.getByTestId("usage-ledger-repair")).toHaveCount(0);
    expect(fs.readFileSync(ledger, "utf8")).not.toContain("not json");
    await expect.poll(budget).toBe("over");
  });
});

test.describe("wave 5 at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, timezoneId: "UTC" });
  test("Sessions, Calendar and Memory have no sideways scroll", async ({ page, server, request }) => {
    await setUpCalendar(server, request);
    await page.clock.setFixedTime(FIXED);
    for (const view of ["sessions", "calendar", "memory"] as const) {
      await page.goto(appUrl(server, `intro=skip&view=${view}`));
      await expect(page.getByTestId(`${view}-view`)).toBeVisible();
      if (view === "sessions") await expect(page.getByTestId("sessions-day")).toHaveCount(7);
      if (view === "calendar") await expect(page.getByTestId("calendar-day")).toHaveCount(7);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, view).toBeLessThanOrEqual(1);
    }
  });
});
