/**
 * e2e/wave3.spec.ts — wave 3, "learning from you", in the browser:
 *  - the bundled Vault Capture sensor, served by the hub and run on a fixture
 *    page (with Tampermonkey's GM_* functions shimmed), asks for consent and,
 *    once allowed, sends events that the server stores as route patterns only;
 *  - the CI Engine view: capture off by default, the toggle, the loop
 *    fixture's top candidate (a sequence) and "Add to backlog", which queues
 *    an item and starts no build;
 *  - the Userscripts view lists the sensor with a working Install link, and
 *    its action buttons stay on screen at phone width;
 *  - Insights over the fixture home: the repeated ask and "Save as skill"
 *    staging a proposal (no live skill).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, appUrl, openView } from "./fixtures";
import { makeRepo, registerProject, startBuild } from "./builds-helpers";
import { rebasedFixture } from "../server/capture/testing";

const here = path.dirname(fileURLToPath(import.meta.url));
const loopFile = path.join(here, "fixtures", "capture", "loop.json");

type Server = { baseURL: string; token: string; home: string; root: string };

async function enableCapture(request: import("@playwright/test").APIRequestContext, server: Server): Promise<void> {
  const r = await request.post(`${server.baseURL}/api/config/home`, { headers: { "x-vault-token": server.token }, data: { capture: { enabled: true } } });
  expect(r.status()).toBe(200);
}

async function seedLoop(request: import("@playwright/test").APIRequestContext, server: Server): Promise<void> {
  const mint = await request.post(`${server.baseURL}/api/capture/installs`, { headers: { "x-vault-token": server.token }, data: {} });
  const { secret } = (await mint.json()) as { secret: string };
  const r = await request.post(`${server.baseURL}/api/capture/events`, { headers: { authorization: `Bearer ${secret}` }, data: rebasedFixture(loopFile) });
  expect(await r.json()).toMatchObject({ accepted: 60 });
}

test.describe("wave 3: learning from you", () => {
  test("the served sensor asks first, then sends route patterns only", async ({ page, server, request }) => {
    await enableCapture(request, server);
    const script = await (await request.get(`${server.baseURL}/api/userscripts/vault-capture.user.js`, { headers: { "x-vault-token": server.token } })).text();
    expect(script.startsWith("// ==UserScript==")).toBe(true);

    // Tampermonkey stand-ins: GM storage in page memory, GM_xmlhttpRequest
    // relayed to the real ingest from Node (as the extension would, outside the page's CORS).
    await page.exposeFunction("__gmPost", async (url: string, headers: Record<string, string>, data: string) => {
      const res = await fetch(url, { method: "POST", headers, body: data });
      return res.status;
    });
    await page.addInitScript(() => {
      const store: Record<string, unknown> = {};
      const w = window as unknown as Record<string, unknown>;
      w["GM_getValue"] = (k: string, d: unknown) => (k in store ? store[k] : d);
      w["GM_setValue"] = (k: string, v: unknown) => { store[k] = v; };
      w["GM_xmlhttpRequest"] = (o: { url: string; headers: Record<string, string>; data: string; onload: (r: { status: number }) => void; onerror: () => void }) => {
        (w["__gmPost"] as (u: string, h: Record<string, string>, d: string) => Promise<number>)(o.url, o.headers, o.data).then((status) => o.onload({ status }), () => o.onerror());
      };
    });
    await page.route("https://app.example.com/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Orders</title><h1>Order 123456</h1><button type=submit>Export</button>" }),
    );
    await page.goto("https://app.example.com/orders/123456?q=secret#frag");
    await page.addScriptTag({ content: script });

    const consent = page.locator("#vs-cap-consent");
    await expect(consent).toBeVisible();
    await expect(consent).toContainText("Never page text, search terms, ids, names or keystrokes");
    // Review m7: the page itself clicking "Turn on" (an untrusted event) does nothing.
    await page.evaluate(() => (document.getElementById("vs-cap-yes") as HTMLButtonElement).click());
    await expect(consent).toBeVisible();
    // Nothing is sent before consent (the server fixture is shared, so count lines rather than expect no file).
    const eventsFile = path.join(server.home, "capture", "events.jsonl");
    const lines = (): string[] => (fs.existsSync(eventsFile) ? fs.readFileSync(eventsFile, "utf8").split("\n").filter(Boolean) : []);
    const before = lines().length;
    await page.waitForTimeout(500);
    expect(lines().length).toBe(before);

    await page.locator("#vs-cap-yes").click();
    await expect(consent).toHaveCount(0);
    await page.locator("button", { hasText: "Export" }).click();
    await page.locator("#vs-cap-dot").click();
    await page.locator('#vs-cap-menu [data-a="sync"]').click();
    await expect.poll(() => lines().length, { timeout: 10_000 }).toBeGreaterThanOrEqual(before + 2);
    const added = lines().slice(before).join("\n");
    expect(added).toContain('"route":"/orders/{id}"');
    expect(added).toContain('"tool":"app.example.com"');
    expect(added).toContain('"control":"submit"');
    expect(added).not.toMatch(/123456|secret|frag|Order|Export/);
  });

  test("CI Engine: the off state, the toggle, the top sequence candidate goes to the backlog and builds nothing", async ({ page, server, request }) => {
    // Capture is off by default (unit-tested on the config default); the
    // server fixture is shared between specs, so set the off state here.
    expect((await request.post(`${server.baseURL}/api/config/home`, { headers: { "x-vault-token": server.token }, data: { capture: { enabled: false } } })).status()).toBe(200);
    await request.delete(`${server.baseURL}/api/capture/events`, { headers: { "x-vault-token": server.token } });
    await page.goto(appUrl(server, "intro=skip&view=ci-engine"));
    await expect(page.getByTestId("ci-engine-view")).toBeVisible();
    await expect(page.getByTestId("capture-consent")).toHaveAttribute("data-enabled", "false");
    await expect(page.getByTestId("capture-empty")).toBeVisible();
    await page.getByTestId("capture-toggle").click();
    await expect(page.getByTestId("capture-consent")).toHaveAttribute("data-enabled", "true");

    await seedLoop(request, server);
    await registerProject(request, server, makeRepo(server.root, "w3-repo"), "w3demo");
    const before = await (await request.get(`${server.baseURL}/api/builds`, { headers: { "x-vault-token": server.token } })).json();
    await page.getByTestId("capture-refresh").click();
    const top = page.getByTestId("capture-candidate").first();
    await expect(top).toHaveAttribute("data-kind", "sequence");
    await expect(top).toContainText("5-step");
    await expect(top.getByTestId("capture-candidate-minutes")).not.toHaveText(/^0 min/);
    await top.getByTestId("capture-add-backlog").click();
    await expect(page.getByTestId("capture-note")).toContainText("Nothing is built");
    await expect(page.getByTestId("capture-candidate").first()).toHaveAttribute("data-status", "queued");

    const backlog = (await (await request.get(`${server.baseURL}/api/backlog`, { headers: { "x-vault-token": server.token } })).json()) as { items: { source: string; status: string; projectId: string }[] };
    expect(backlog.items.filter((i) => i.source === "capture" && i.projectId === "w3demo")).toEqual([expect.objectContaining({ status: "queued" })]);
    const after = await (await request.get(`${server.baseURL}/api/builds`, { headers: { "x-vault-token": server.token } })).json();
    expect(after).toEqual(before);
  });

  test("Userscripts lists the sensor with an Install link; Insights stages a skill proposal", async ({ page, server, request }) => {
    await page.goto(appUrl(server, "intro=skip&view=userscripts"));
    const row = page.locator('[data-testid="userscript-row"][data-script-id="vault-capture"]');
    await expect(row).toContainText("Vault Capture");
    await expect(row).toContainText("every site");
    await expect(row.getByTestId("userscript-install")).toHaveAttribute("href", "/api/userscripts/vault-capture.user.js");

    await openView(page, "insights");
    const first = page.getByTestId("insights-repeat").first();
    await page.getByTestId("insights-range-3650").click();
    await expect(first).toContainText("5×");
    await expect(first).toContainText(/release checklist/i);
    const proposalsBefore = ((await (await request.get(`${server.baseURL}/api/evolve/proposals`, { headers: { "x-vault-token": server.token } })).json()) as { proposals: unknown[] }).proposals.length;
    const skillsBefore = (await (await request.get(`${server.baseURL}/api/skills`, { headers: { "x-vault-token": server.token } })).json()) as { skills: unknown[] };
    await page.getByTestId("insights-save-skill").first().click();
    await expect(page.getByTestId("insights-saved").first()).toContainText("Staged for review");
    const proposals = ((await (await request.get(`${server.baseURL}/api/evolve/proposals`, { headers: { "x-vault-token": server.token } })).json()) as { proposals: { kind: string }[] }).proposals;
    expect(proposals.length).toBe(proposalsBefore + 1);
    const skills = (await (await request.get(`${server.baseURL}/api/skills`, { headers: { "x-vault-token": server.token } })).json()) as { skills: unknown[] };
    expect(skills.skills).toEqual(skillsBefore.skills);
  });
});

test.describe("wave 3 review", () => {
  test("Builds lists a build's userscripts before Accept; the CI Engine revokes one install", async ({ page, server, request }) => {
    const h = { "x-vault-token": server.token };
    await registerProject(request, server, makeRepo(server.root, "w3r-repo"), "w3review");
    const id = await startBuild(request, server, "Add a userscript", "w3review");
    await page.goto(appUrl(server, "intro=skip&view=builds"));
    const item = page.locator(`[data-testid="ci-build-item"][data-build-id="${id}"]`);
    await expect(item.locator("[data-status]")).toHaveAttribute("data-status", "ready", { timeout: 20_000 });
    await item.click();
    const narrow = page.locator('[data-testid="ci-userscript"][data-file="tools/narrow.user.js"]');
    const wide = page.locator('[data-testid="ci-userscript"][data-file="tools/wide.user.js"]');
    await expect(narrow.getByTestId("ci-userscript-verdict")).toHaveText("will be registered");
    await expect(narrow).toContainText("https://reports.example.com/*");
    await expect(narrow).toContainText("api.example.com");
    await expect(narrow).toContainText("GM_xmlhttpRequest");
    await expect(wide.getByTestId("ci-userscript-verdict")).toHaveText("will not be registered");
    await expect(wide).toContainText("matches every site");

    // Two installs; revoke one from the CI Engine view.
    const a = (await (await request.post(`${server.baseURL}/api/capture/installs`, { headers: h, data: {} })).json()) as { id: string };
    await request.post(`${server.baseURL}/api/capture/installs`, { headers: h, data: {} });
    const before = ((await (await request.get(`${server.baseURL}/api/capture/status`, { headers: h })).json()) as { installs: unknown[] }).installs.length;
    await page.goto(appUrl(server, "intro=skip&view=ci-engine"));
    page.once("dialog", (d) => void d.accept());
    await page.locator(`[data-testid="capture-install"][data-install-id="${a.id}"]`).getByTestId("capture-revoke-one").click();
    await expect(page.getByTestId("capture-note")).toContainText(`Install ${a.id} was revoked`);
    await expect(page.locator(`[data-testid="capture-install"][data-install-id="${a.id}"]`)).toHaveCount(0);
    const after = ((await (await request.get(`${server.baseURL}/api/capture/status`, { headers: h })).json()) as { installs: unknown[] }).installs.length;
    expect(after).toBe(before - 1);
  });

  test("review 2 (MINOR 5): Copy on the sensor warns that this browser's installed copy will stop, and Cancel changes nothing", async ({ page, server, request }) => {
    const h = { "x-vault-token": server.token };
    await page.goto(appUrl(server, "intro=skip&view=userscripts"));
    const row = page.locator('[data-testid="userscript-row"][data-script-id="vault-capture"]');
    await expect(row).toBeVisible();
    const status = async () => (await (await request.get(`${server.baseURL}/api/capture/status`, { headers: h })).json()) as { installs: { id: string; createdAt: number }[] };
    const before = await status();
    let message = "";
    page.once("dialog", (d) => {
      message = d.message();
      void d.dismiss();
    });
    let fetched = false;
    page.on("request", (r) => {
      if (r.url().includes("/api/userscripts/vault-capture.user.js")) fetched = true;
    });
    await row.getByTestId("userscript-copy").click();
    await expect.poll(() => message).toMatch(/stops sending/);
    await page.waitForTimeout(300);
    expect(fetched).toBe(false);
    expect(await status()).toEqual(before);
    // Other scripts copy without a warning (nothing to rotate).
  });
});

test.describe("wave 3 on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("Userscripts, CI Engine and Insights fit: no sideways scroll and the Install button is fully on screen", async ({ page, server, request }) => {
    await enableCapture(request, server);
    await seedLoop(request, server);
    for (const view of ["userscripts", "ci-engine", "insights"] as const) {
      await page.goto(appUrl(server, `intro=skip&view=${view}`));
      await expect(page.getByTestId(`${view}-view`)).toBeVisible();
      if (view === "ci-engine") await expect(page.getByTestId("capture-candidate").first()).toBeVisible();
      if (view === "insights") await expect(page.getByTestId("insights-sources")).toBeVisible();
      const overflow = await page.evaluate((v) => {
        const el = document.querySelector(`[data-testid="${v}-view"]`)!;
        return el.scrollWidth - el.clientWidth;
      }, view);
      expect(overflow, view).toBeLessThanOrEqual(1);
    }
    await page.goto(appUrl(server, "intro=skip&view=userscripts"));
    const box = await page.locator('[data-script-id="vault-capture"]').getByTestId("userscript-install").boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  });
});
