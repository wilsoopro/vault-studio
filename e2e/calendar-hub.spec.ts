/**
 * e2e/calendar-hub.spec.ts — the Calendar Hub page end to end, with a
 * synthetic ICS feed served from a local http://127.0.0.1 server (e2e/boot.ts
 * passes icsAllowLoopbackHttp) and the recording desktop notifier (one JSON
 * line per notification in <home>/desktop-notify.log):
 *   add the feed through the ICS setup card → its events show;
 *   hide and show the Personal layer;
 *   create a rule (keyword, High, 30m, meeting prep) → the High badge;
 *   Sync now → one fired reminder and exactly one desktop notification;
 *   open the prepared draft → the event title, the file in <vault>/Drafts,
 *   and no image anywhere on the page.
 * Real time is used (the server's tick and the feed share the clock); the
 * zone is UTC and the work hours cover the whole day, so no quiet hours.
 */
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, appUrl, type ServerHandle } from "./fixtures";

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "calendar-hub", "sample.ics");
const TITLE = "Safety walk with the day team";
const MARKER = "<!-- vault-studio calendar-hub draft v1 -->";

function patchConfig(server: ServerHandle, patch: Record<string, unknown>): void {
  const file = path.join(server.home, "config.json");
  const cur = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  fs.writeFileSync(file, JSON.stringify({ ...cur, ...patch }));
}

/** 20261025T101500Z */
const icsUtc = (ts: number): string => new Date(ts).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsDate = (ts: number): string => new Date(ts).toISOString().slice(0, 10).replace(/-/g, "");

/** Serve the fixture with the event 20 minutes from now; returns the feed URL and a closer. */
async function serveFeed(): Promise<{ url: string; close: () => Promise<void> }> {
  const now = Date.now();
  const soon = Math.ceil((now + 20 * 60_000) / 60_000) * 60_000;
  const body = fs
    .readFileSync(fixture, "utf8")
    .replaceAll("{{SOON}}", icsUtc(soon))
    .replaceAll("{{SOON_END}}", icsUtc(soon + 30 * 60_000))
    .replaceAll("{{TODAY}}", icsDate(now))
    .replaceAll("{{TOMORROW}}", icsDate(now + 86_400_000))
    .replace(/\r?\n/g, "\r\n");
  const srv = http.createServer((req, res) => {
    if (req.url !== "/feeds/e2e-private-token/basic.ics") {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": "text/calendar; charset=utf-8" }).end(body);
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const { port } = srv.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/feeds/e2e-private-token/basic.ics`, close: () => new Promise((r) => srv.close(() => r())) };
}

function notifyLines(server: ServerHandle): string[] {
  try {
    return fs.readFileSync(path.join(server.home, "desktop-notify.log"), "utf8").split("\n").filter((l) => l.trim());
  } catch {
    return [];
  }
}

test.describe("Calendar Hub", () => {
  test.use({ timezoneId: "UTC" });

  test("ICS source, layers, a rule with a badge, a reminder and a draft", async ({ page, server }) => {
    const vault = path.join(server.root, "Vault");
    fs.mkdirSync(vault, { recursive: true });
    patchConfig(server, { timezone: "UTC", schedule: { workDays: [1, 2, 3, 4, 5, 6, 7], start: "00:00", end: "23:59" }, vault: { root: vault } });
    await server.restart();
    const feed = await serveFeed();
    try {
      await page.goto(appUrl(server, "intro=skip&view=calendar-hub"));
      await expect(page.getByTestId("calendar-hub-view")).toBeVisible();

      // Add the feed through its setup card: the card carries the official links.
      await page.getByTestId("hub-add-source").click();
      await page.getByTestId("hub-choose-ics").click();
      const card = page.getByTestId("hub-setup-ics");
      await expect(card.locator('a[href="https://support.google.com/calendar/answer/37648"]')).toBeVisible();
      await page.getByTestId("hub-ics-label").fill("Home calendar");
      await page.getByTestId("hub-ics-url").fill(feed.url);
      await page.getByTestId("hub-ics-layer").selectOption("personal");
      await page.getByTestId("hub-ics-add").click();
      await expect(page.getByTestId("hub-source-row")).toHaveCount(1);
      await expect(page.getByTestId("hub-notice")).toContainText("Synced 1 of 1 source: +2");
      const events = page.getByTestId("hub-event");
      await expect(events).toHaveCount(2);
      await expect(page.locator('[data-testid="hub-event"][data-layer="personal"]')).toHaveCount(2);
      // The page shows the feed's host only, never its secret path.
      await expect(page.getByTestId("hub-source-row")).not.toContainText("e2e-private-token");

      // Hide the Personal layer, then show it again.
      const personal = page.getByTestId("hub-layer-personal");
      await expect(personal).toHaveAttribute("aria-pressed", "true");
      await personal.click();
      await expect(personal).toHaveAttribute("aria-pressed", "false");
      await expect(events).toHaveCount(0);
      await personal.click();
      await expect(personal).toHaveAttribute("aria-pressed", "true");
      await expect(events).toHaveCount(2);

      // A rule: the soon event becomes High with a 30m reminder and a meeting-prep draft.
      await page.getByTestId("hub-rule-add").click();
      await expect(page.getByTestId("hub-rule-form")).toBeVisible();
      await page.getByTestId("hub-rule-name").fill("Safety walks");
      await page.getByTestId("hub-rule-keywords").fill("safety walk");
      await page.getByTestId("hub-rule-importance").selectOption("high");
      await page.getByTestId("hub-rule-reminders").fill("30m");
      await page.getByTestId("hub-rule-draft").selectOption("meeting-prep");
      await page.getByTestId("hub-rule-save").click();
      await expect(page.getByTestId("hub-rule-row")).toHaveCount(1);
      await expect(page.getByTestId("hub-badge-high")).toHaveCount(1);
      await expect(page.locator('[data-testid="hub-event"][data-importance="high"]')).toContainText(TITLE);

      // Sync now: the 30m reminder is due (the event starts in about 20 minutes).
      await page.getByTestId("hub-sync").click();
      await expect(page.getByTestId("hub-reminder")).toHaveCount(1);
      await expect(page.getByTestId("hub-reminder")).toContainText(TITLE);
      await expect.poll(() => notifyLines(server).length).toBe(1);
      expect(JSON.parse(notifyLines(server)[0]!)).toMatchObject({ title: `Reminder: ${TITLE}` });

      // The draft was prepared ahead: open it from the Drafts card.
      await expect(page.getByTestId("hub-draft-row")).toHaveCount(1);
      await page.getByTestId("hub-draft-open").click();
      await expect(page.getByTestId("hub-draft-view")).toContainText(`Meeting prep: ${TITLE}`);
      await expect(page.getByTestId("hub-draft-file")).toContainText("Drafts/");
      const dir = path.join(vault, "Drafts");
      const files = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
      expect(files).toHaveLength(1);
      expect(fs.readFileSync(path.join(dir, files[0]!), "utf8").split(/\r?\n/)[0]).toBe(MARKER);

      // The invitation carried a markdown image and an <img> tag: neither renders.
      await page.getByTestId("hub-event").filter({ hasText: TITLE }).click();
      await expect(page.getByTestId("hub-event-detail")).toContainText("Bring boots.");
      await expect(page.getByTestId("calendar-hub-view").locator("img")).toHaveCount(0);

      // Still one notification after the page settles (the ledger fires once).
      const [again] = await Promise.all([
        page.waitForResponse((r) => r.url().includes("/api/calendar-hub/sync") && r.request().method() === "POST"),
        page.getByTestId("hub-sync").click(),
      ]);
      expect(again.status()).toBe(200);
      expect(((await again.json()) as { fired: number }).fired).toBe(0);
      expect(notifyLines(server)).toHaveLength(1);
    } finally {
      await feed.close();
    }
  });
});
