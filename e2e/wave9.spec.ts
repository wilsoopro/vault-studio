/**
 * e2e/wave9.spec.ts — wave 9 in a real browser: plugins listed as Apps.
 *   - the navigation rail's Apps group lists them (the builtin example and a
 *     data-home plugin that declares nav + summary), in nav.order;
 *   - Home's Apps row shows each card's state word and headline;
 *   - a click (rail or card) opens the panel full-page with the address bar
 *     at ?view=panels&app=<id>, and the deep link reloads into it;
 *   - "All panels" and leaving for another view drop app= from the URL, and
 *     a stale app= link falls back to the Panels view.
 */
import fs from "node:fs";
import path from "node:path";
import { test, expect, appUrl, type ServerHandle } from "./fixtures";

const APP_PLUGIN = `export default {
  title: "Status app",
  nav: { section: "Apps", icon: "Gauge", order: 1 },
  summary() { return { state: "warn", headline: "Feed is stale" }; },
  panel() { return '<!doctype html><html><body><h1 id="hi">Status app panel</h1></body></html>'; },
};`;

async function installApp(server: ServerHandle): Promise<void> {
  fs.mkdirSync(path.join(server.home, "plugins", "status-app"), { recursive: true });
  fs.writeFileSync(path.join(server.home, "plugins", "status-app", "plugin.mjs"), APP_PLUGIN);
  await server.restart();
}

test.describe("wave 9: Apps", () => {
  test("the rail's Apps group and Home's cards open an App full-page", async ({ page, server }) => {
    await installApp(server);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(appUrl(server, "intro=skip&view=home"));

    // Rail (Phase B): eight destinations, then ONE optional Apps group listing the
    // installed Apps (the builtin Example Panel is a Panel, not a rail App).
    const group = page.getByTestId("nav-group-apps");
    await expect(group).toBeVisible();
    await expect(group.locator("a")).toHaveText(["Status app"]);
    const groups = await page.locator("[data-testid^=nav-group-]").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
    expect(groups).toEqual(["nav-group-apps"]);
    await expect(page.locator("[data-testid^=nav-dest-], [data-testid=view-home], [data-testid=view-chat], [data-testid=view-connections], [data-testid=view-settings]")).toHaveCount(8);

    // Home: state word + headline from summary().
    const card = page.getByTestId("home-app-status-app");
    await expect(card).toHaveAttribute("data-state", "warn");
    await expect(card).toContainText("Warning");
    await expect(card).toContainText("Feed is stale");
    // The builtin Example Panel is no longer registered (23 Oct import): only installed Apps show.
    await expect(page.getByTestId("home-app-example")).toHaveCount(0);

    // Card click: full-page App, deep-linkable.
    await card.click();
    await expect(page.getByTestId("app-view")).toBeVisible();
    await expect(page.getByTestId("panels-view")).toHaveCount(0);
    await expect(page.frameLocator("[data-testid=panel-frame-status-app]").locator("#hi")).toHaveText("Status app panel");
    expect(new URL(page.url()).searchParams.get("app")).toBe("status-app");
    await expect(page.getByTestId("nav-app-status-app")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("view-panels")).not.toHaveAttribute("aria-current", "page");

    await page.reload();
    await expect(page.getByTestId("app-view")).toBeVisible();
    await expect(page.getByTestId("panel-frame-status-app")).toBeVisible();

    // "All panels" returns to the Panels view and drops app=.
    await page.getByTestId("app-all-panels").click();
    await expect(page.getByTestId("panels-view")).toBeVisible();
    expect(new URL(page.url()).searchParams.get("app")).toBeNull();

    // Rail click opens the App again; a view link leaves it.
    await page.getByTestId("nav-app-status-app").click();
    await expect(page.getByTestId("panel-frame-status-app")).toBeVisible();
    await page.getByTestId("view-home").click();
    await expect(page.getByTestId("home-view")).toBeVisible();
    expect(new URL(page.url()).searchParams.get("app")).toBeNull();
  });

  test("a stale App deep link falls back to the Panels view and drops app=", async ({ page, server }) => {
    await page.goto(appUrl(server, "intro=skip&view=panels&app=no-such-app"));
    await expect(page.getByTestId("panels-view")).toBeVisible();
    await expect(page.getByTestId("app-view")).toHaveCount(0);
    await expect.poll(() => new URL(page.url()).searchParams.get("app")).toBeNull();
  });
});
