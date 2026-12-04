/**
 * e2e/recorder-rules.spec.ts — "What gets recorded" on the CI Engine page:
 * block a site, save, see it listed, reload and it is still there; switch to
 * "only record the sites I list"; a bad entry shows the server's message; and
 * newly blocked sites offer to delete what was already recorded.
 */
import { test, expect, appUrl } from "./fixtures";

test.describe("what gets recorded", () => {
  test("block a site, keep it across a reload, switch to only-listed mode", async ({ page, server, request }) => {
    const headers = { "x-vault-token": server.token };
    const reset = { enabled: false, siteMode: "all", allowHosts: [], denyHosts: [], denyCategories: [], desktopApps: true, appDetail: "kind", skipAppKinds: [], denyApps: [] };
    expect((await request.post(`${server.baseURL}/api/config/home`, { headers, data: { capture: reset } })).status()).toBe(200);
    await request.delete(`${server.baseURL}/api/capture/events`, { headers });

    await page.goto(appUrl(server, "intro=skip&view=ci-engine"));
    const card = page.getByTestId("capture-rules");
    await expect(card).toBeVisible();
    await expect(card.getByTestId("rules-builtin")).toContainText(/cannot be turned off/i);
    await expect(card.getByTestId("rules-save")).toBeDisabled();

    // A bad entry is refused with the reason, and no chip is made.
    await card.getByTestId("rules-deny-input").fill("bad host!");
    await card.getByTestId("rules-deny-add").click();
    await expect(card.getByTestId("rules-deny-error")).toContainText(/letters, digits/);
    await expect(card.getByTestId("rules-deny-chip")).toHaveCount(0);

    // Block a site; nothing is saved until Save.
    await card.getByTestId("rules-deny-input").fill("https://Blocked.example.com/path");
    await card.getByTestId("rules-deny-add").click();
    await expect(card.getByTestId("rules-deny-chip")).toContainText("blocked.example.com");
    await card.getByTestId("rules-cat-social").check();
    await card.getByTestId("rules-save").click();
    await expect(card.getByTestId("rules-note")).toContainText(/saved/i);

    await page.reload();
    const again = page.getByTestId("capture-rules");
    await expect(again.getByTestId("rules-deny-chip")).toContainText("blocked.example.com");
    await expect(again.getByTestId("rules-cat-social")).toBeChecked();

    // Only-listed mode: an allow list appears and persists.
    await again.getByTestId("rules-mode-only").check();
    await again.getByTestId("rules-allow-input").fill("work.example.com");
    await again.getByTestId("rules-allow-add").click();
    await again.getByTestId("rules-save").click();
    await expect(again.getByTestId("rules-note")).toContainText(/saved/i);
    await page.reload();
    const last = page.getByTestId("capture-rules");
    await expect(last.getByTestId("rules-mode-only")).toBeChecked();
    await expect(last.getByTestId("rules-allow-chip")).toContainText("work.example.com");

    // The page's own on/off switch must not reset the rules.
    await last.getByTestId("rules-mode-all").check();
    await last.getByTestId("rules-save").click();
    await expect(last.getByTestId("rules-note")).toContainText(/saved/i);
    await page.getByTestId("capture-toggle").click();
    await expect(page.getByTestId("capture-consent")).toHaveAttribute("data-enabled", "true");
    await page.reload();
    await expect(page.getByTestId("capture-rules").getByTestId("rules-deny-chip")).toContainText("blocked.example.com");
    await page.getByTestId("capture-rules").getByTestId("rules-mode-only").check();
    await expect(page.getByTestId("capture-rules").getByTestId("rules-allow-chip")).toContainText("work.example.com");

    await request.post(`${server.baseURL}/api/config/home`, { headers, data: { capture: reset } });
  });

  test("stop recording a one-character program without blocking other programs", async ({ page, server, request }) => {
    const headers = { "x-vault-token": server.token };
    expect((await request.post(`${server.baseURL}/api/config/home`, { headers, data: { capture: { enabled: true, appDetail: "program" } } })).status()).toBe(200);
    await request.delete(`${server.baseURL}/api/capture/events`, { headers });
    const mint = await request.post(`${server.baseURL}/api/capture/installs`, { headers, data: {} });
    const { secret } = (await mint.json()) as { secret: string };
    const events = ["app:x", "app:excel"].map((tool) => ({ ts: Date.now(), tool, route: "/", action: "pageview", session: "s_rules1" }));
    expect((await request.post(`${server.baseURL}/api/capture/events`, { headers: { authorization: `Bearer ${secret}` }, data: { events } })).status()).toBe(200);
    await page.goto(appUrl(server, "intro=skip&view=ci-engine"));
    const card = page.getByTestId("capture-rules");
    const item = card.getByTestId("rules-seen-item").filter({ hasText: "app:x" });
    await expect(item).toBeVisible();
    await item.getByTestId("rules-seen-stop").click();
    await expect(card.getByTestId("rules-denyapps-chip")).toContainText("x");
    page.on("dialog", (d) => void d.accept());
    await card.getByTestId("rules-save").click();
    await expect(card.getByTestId("rules-note")).toContainText(/deleted 1 event/i);
    const rules = await (await request.get(`${server.baseURL}/api/capture/rules`, { headers })).json();
    expect(rules.denyApps).toEqual(["x"]);
    expect(rules.seen.map((entry: { tool: string }) => entry.tool)).toEqual(["app:spreadsheet"]);
  });

  test("a newly blocked site offers to delete what was already recorded", async ({ page, server, request }) => {
    const headers = { "x-vault-token": server.token };
    expect((await request.post(`${server.baseURL}/api/config/home`, { headers, data: { capture: { enabled: true, denyHosts: [], siteMode: "all", allowHosts: [], denyCategories: [] } } })).status()).toBe(200);
    await request.delete(`${server.baseURL}/api/capture/events`, { headers });
    const mint = await request.post(`${server.baseURL}/api/capture/installs`, { headers, data: {} });
    const { secret } = (await mint.json()) as { secret: string };
    const now = Date.now();
    const events = Array.from({ length: 3 }, (_, i) => ({ ts: now - 60_000 + i * 1000, tool: "docs.example.com", route: "/home", action: "pageview", session: "s_rules1" }));
    await request.post(`${server.baseURL}/api/capture/events`, { headers: { authorization: `Bearer ${secret}` }, data: { events } });

    await page.goto(appUrl(server, "intro=skip&view=ci-engine"));
    const card = page.getByTestId("capture-rules");
    const item = card.getByTestId("rules-seen-item").filter({ hasText: "docs.example.com" });
    await expect(item).toBeVisible();
    await item.getByTestId("rules-seen-stop").click();
    await expect(card.getByTestId("rules-deny-chip")).toContainText("docs.example.com");

    let asked = "";
    page.on("dialog", (d) => { asked = d.message(); void d.accept(); });
    await card.getByTestId("rules-save").click();
    await expect(card.getByTestId("rules-note")).toContainText(/deleted 3 events/i);
    expect(asked).toMatch(/3 events/);

    await request.post(`${server.baseURL}/api/config/home`, { headers, data: { capture: { enabled: false, denyHosts: [] } } });
    await request.delete(`${server.baseURL}/api/capture/events`, { headers });
  });
});
