/**
 * e2e/money.spec.ts — the optional built-in Money app (docs/MONEY.md) in a real browser:
 *   - a fresh home EXCLUDES Money (config apps.money defaults to false): no route;
 *   - with apps.money: true and a restart, Home shows the Money card as "Not set up",
 *     Apps → Money opens its panel on the setup screen (choose a PIN), and its routes
 *     receive request bodies through Studio (bridgeBody) and report no vault yet.
 * The switch is turned back off afterwards, because the server fixture is shared by the
 * worker's other specs (which expect a home with no Money).
 */
import fs from "node:fs";
import path from "node:path";
import { test, expect, appUrl } from "./fixtures";

function setMoney(home: string, on: boolean): void {
  const file = path.join(home, "config.json");
  const cfg = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  cfg["apps"] = { ...((cfg["apps"] as Record<string, unknown>) ?? {}), money: on };
  fs.writeFileSync(file, JSON.stringify(cfg));
}

test.describe.serial("Money (optional built-in app)", () => {
  test.afterAll(async ({ server }) => {
    setMoney(server.home, false);
    await server.restart({ samePort: true });
  });

  test("is excluded by default: no Money route on a fresh home", async ({ page, server }) => {
    const res = await page.request.post(`${server.baseURL}/api/plugins/money/status`, {
      headers: { "x-vault-token": server.token },
      data: { probe: "money" },
    });
    expect(res.status()).toBe(404);
  });

  test("apps.money: true installs it: Home card, setup screen and status route", async ({ page, server }) => {
    setMoney(server.home, true);
    const { baseURL, token } = await server.restart({ samePort: true });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(appUrl({ ...server, baseURL, token }, "intro=skip&view=home"));

    await expect(page.getByTestId("home-app-money")).toContainText("Not set up");

    await page.getByTestId("nav-app-money").click();
    await expect(page.getByTestId("panel-frame-money")).toBeVisible();
    await expect(page.frameLocator("[data-testid=panel-frame-money]").getByText("Choose a PIN (6 to 12 digits)")).toBeVisible();

    const res = await page.request.post(`${baseURL}/api/plugins/money/status`, {
      headers: { "x-vault-token": token },
      data: { probe: "money" },
    });
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ setUp: false, unlocked: false, bridgeBody: true });
  });
});
