/**
 * e2e/recorder-assist.spec.ts — the workflow recorder reachable from the
 * Command Centre, set up in plain steps and explained in plain words; and
 * JARVIS understanding a request that matches no phrase (the mock model stands
 * in for the user's own), showing how it read the request, and asking before
 * it runs anything on the laptop (a loopback stand-in plays the desktop agent;
 * without one the command is answered as "cannot run here", with no gate).
 */
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, appUrl, voiceCommandsOn } from "./fixtures";
import { makeRepo, registerProject } from "./builds-helpers";
import { rebasedFixture } from "../server/capture/testing";

const here = path.dirname(fileURLToPath(import.meta.url));
const loopFile = path.join(here, "fixtures", "capture", "loop.json");

test.describe("recorder on the hub, explained", () => {
  test("Command Centre lists the recorder; the setup steps turn it on; a candidate is explained; the desktop sensor is offered", async ({ page, server, request }) => {
    const headers = { "x-vault-token": server.token };
    expect((await request.post(`${server.baseURL}/api/config/home`, { headers, data: { capture: { enabled: false } } })).status()).toBe(200);
    await request.delete(`${server.baseURL}/api/capture/events`, { headers });

    // The hub: a recorder card that says it is off and opens the recorder.
    await page.goto(appUrl(server, "intro=skip&view=command-centre"));
    const card = page.getByTestId("cc-domain-recorder");
    await expect(card).toBeVisible();
    await expect(page.getByTestId("cc-domain-status-recorder")).toContainText(/off/i);
    await card.getByRole("button", { name: "Set up recorder" }).click();
    await expect(page.getByTestId("ci-engine-view")).toBeVisible();

    // The checklist: step one is a button, and it turns capture on.
    const setup = page.getByTestId("capture-setup");
    await expect(setup).toBeVisible();
    await expect(page.getByTestId("capture-setup-on")).toHaveAttribute("data-done", "false");
    await page.getByTestId("capture-setup-turn-on").click();
    await expect(page.getByTestId("capture-consent")).toHaveAttribute("data-enabled", "true");
    await expect(page.getByTestId("capture-setup-on")).toHaveAttribute("data-done", "true");
    await expect(page.getByTestId("capture-desktop-sensor")).toBeEnabled();

    // Seed a day of events as a sensor would, plus a project so nothing is left to set up.
    const mint = await request.post(`${server.baseURL}/api/capture/installs`, { headers, data: {} });
    const { secret } = (await mint.json()) as { secret: string };
    expect(await (await request.post(`${server.baseURL}/api/capture/events`, { headers: { authorization: `Bearer ${secret}` }, data: rebasedFixture(loopFile) })).json()).toMatchObject({ accepted: 60 });
    await registerProject(request, server, makeRepo(server.root, "rec-repo"), "recdemo");
    await page.getByTestId("capture-refresh").click();

    const top = page.getByTestId("capture-candidate").first();
    await expect(top).toHaveAttribute("data-kind", "sequence");
    await top.getByTestId("capture-explain").click();
    const why = top.getByTestId("capture-explanation");
    await expect(why).toBeVisible();
    await expect(why).toHaveAttribute("data-ai", "true");
    await expect(why).toContainText("userscript");

    // The desktop sensor download is the user's own file: a secret, a loopback address, no placeholder left.
    const sensor = await request.post(`${server.baseURL}/api/capture/desktop-sensor`, { headers });
    expect(sensor.status()).toBe(200);
    const text = await sensor.text();
    expect(text).toContain("http://127.0.0.1:");
    expect(text).not.toContain("__VS_CAPTURE_SECRET__");
    expect((await request.post(`${server.baseURL}/api/capture/desktop-sensor`)).status()).toBe(401);

    // Back on the hub the card now reports what the recorder found.
    await page.goto(appUrl(server, "intro=skip&view=command-centre"));
    await expect(page.getByTestId("cc-domain-status-recorder")).not.toContainText(/off/i);

    await request.post(`${server.baseURL}/api/config/home`, { headers, data: { capture: { enabled: false } } });
    await request.delete(`${server.baseURL}/api/capture/events`, { headers });
  });
});

test.describe("sensor install link (any browser on this computer)", () => {
  test("a browser that is not signed in opens the link, gets the steps and the sensor, and the page shows when events arrive", async ({ browser, page, server, request }) => {
    const headers = { "x-vault-token": server.token };
    expect((await request.post(`${server.baseURL}/api/config/home`, { headers, data: { capture: { enabled: true } } })).status()).toBe(200);

    // Studio's own page makes the link (the signed-in side).
    await page.goto(appUrl(server, "intro=skip&view=ci-engine"));
    await page.getByTestId("capture-consent").getByTestId("sensor-install-create").click();
    const url = await page.getByTestId("sensor-install-url").first().inputValue();
    expect(url).toMatch(/\/api\/capture\/install\/[A-Za-z0-9_-]{32}$/);

    // Another browser profile with no Studio cookie at all.
    const other = await browser.newContext();
    const tab = await other.newPage();
    const errors: string[] = [];
    tab.on("pageerror", (e) => errors.push(e.message));
    tab.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    await tab.goto(url.replace(/^http:\/\/127\.0\.0\.1:\d+/, server.baseURL));
    await expect(tab.getByRole("heading", { level: 1 })).toContainText("Install Vault Capture in");
    await expect(tab.locator("#vs-status")).toHaveClass(/waiting/);

    // The userscript manager fetches the script; then the sensor turns on and sends.
    const script = await (await other.request.get(`${url.replace(/^http:\/\/127\.0\.0\.1:\d+/, server.baseURL)}/vault-capture.user.js`)).text();
    const secret = /CAPTURE_SECRET = "([^"]+)"/.exec(script)?.[1] ?? "";
    expect(secret.length).toBeGreaterThan(30);
    await expect(tab.locator("#vs-status")).toHaveClass(/downloaded/, { timeout: 10_000 });
    expect((await request.get(`${server.baseURL}/api/capture/policy`, { headers: { authorization: `Bearer ${secret}` } })).status()).toBe(200);
    await expect(tab.locator("#vs-status")).toHaveClass(/connected/, { timeout: 10_000 });
    const sent = await request.post(`${server.baseURL}/api/capture/events`, { headers: { authorization: `Bearer ${secret}` }, data: { events: [{ ts: Date.now(), tool: "work.example.com", route: "/orders", action: "pageview", session: "s_link" }] } });
    expect(sent.status()).toBe(200);
    await expect(tab.locator("#vs-status")).toHaveClass(/receiving/, { timeout: 10_000 });
    await expect(tab.locator("#vs-status")).toContainText("events are arriving");
    // The page's script ran under its strict CSP without errors.
    expect(errors).toEqual([]);
    // The link never signed that browser in.
    expect((await other.request.get(`${server.baseURL}/api/capture/status`)).status()).toBe(401);
    await other.close();

    // Back in Studio: the install is named after the browser and shows it has sent.
    await page.getByTestId("capture-refresh").click();
    await expect(page.getByTestId("capture-install").filter({ hasText: "last sent" })).toHaveCount(1);

    await request.post(`${server.baseURL}/api/config/home`, { headers, data: { capture: { enabled: false } } });
    await request.delete(`${server.baseURL}/api/capture/events`, { headers });
  });
});

test.describe("jarvis understands", () => {
  test("a request in the user's own words is read, shown, and answered; a laptop command waits for a yes; an unknown one offers the closest", async ({ page, server }) => {
    // A stand-in for the desktop agent on loopback: Studio only arms its gate
    // for a laptop command when the agent answers its handshake (GET / with
    // the X-Jarvis header, then GET /intents). It records the body of every
    // /command, so a failure shows what would have run.
    await voiceCommandsOn(page);
    const commands: string[] = [];
    const agent = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        if (req.method === "POST" && req.url === "/command") commands.push(Buffer.concat(chunks).toString("utf8"));
        const body = req.url === "/intents" ? JSON.stringify({ ok: true, intents: [] }) : "{}";
        res.writeHead(200, { "content-type": "application/json", "x-jarvis": "1" });
        res.end(body);
      });
    });
    await new Promise<void>((resolve) => agent.listen(0, "127.0.0.1", resolve));
    const view = page.getByTestId("jarvis-view");
    const input = view.getByTestId("jarvis-input");
    const configPath = path.join(server.home, "config.json");
    // Set only once the shared config is about to change, so the cleanup knows whether to put it back.
    let savedConfig: string | undefined;
    // Everything after listen is inside the try: whatever fails, the stand-in
    // is closed and the shared server's config is put back.
    try {
      const agentPort = (agent.address() as AddressInfo).port;

      await page.goto(appUrl(server, "intro=skip&view=jarvis"));
      await expect(view.getByTestId("jarvis-intents")).toContainText("what time is it");

      // No phrase matches these words; the model picks the command and JARVIS says how it read them.
      await input.fill("tell me the time please");
      await input.press("Enter");
      await expect(view.getByTestId("jarvis-understood").last()).toContainText("what time is it");
      await expect(view.getByTestId("jarvis-msg").filter({ hasText: /^It's / })).toBeVisible();

      // With no desktop agent answering, a laptop command is read, then answered
      // plainly at once: no gate is armed for something that cannot run.
      await input.fill("could you bring up notepad for me");
      await input.press("Enter");
      await expect(view.getByTestId("jarvis-understood").last()).toContainText("open notepad");
      await expect(view.getByTestId("jarvis-feed")).toContainText("runs on your Windows computer");
      await expect(view.getByTestId("jarvis-confirm")).toHaveCount(0);

      // With the desktop agent online, the same command is never run on a guess:
      // it asks first, and cancel drops it without sending anything to the laptop.
      // The agent's port lives only in config.json (no form or route sends it),
      // so point it at the stand-in there and restart on the same address.
      savedConfig = fs.readFileSync(configPath, "utf8");
      fs.writeFileSync(configPath, JSON.stringify({ ...(JSON.parse(savedConfig) as object), jarvis: { desktopAgentPort: agentPort } }));
      await server.restart({ samePort: true });
      await page.goto(appUrl(server, "intro=skip&view=jarvis"));
      await expect(view.getByTestId("jarvis-intents")).toContainText("what time is it");
      await input.fill("could you bring up notepad for me");
      await input.press("Enter");
      await expect(view.getByTestId("jarvis-understood").last()).toContainText("open notepad");
      await expect(view.getByTestId("jarvis-confirm")).toBeVisible();
      await view.getByTestId("jarvis-cancel").click();
      await expect(view.getByTestId("jarvis-confirm")).toHaveCount(0);
      await expect(view.getByTestId("jarvis-feed")).toContainText(/cancel/i);
      expect(commands).toEqual([]);
    } finally {
      // Stop the stand-in first, so it is closed even when the restart below fails.
      agent.closeAllConnections();
      await new Promise<void>((resolve) => agent.close(() => resolve()));
      // Later specs share this server: put its config back.
      if (savedConfig !== undefined) {
        fs.writeFileSync(configPath, savedConfig);
        await server.restart({ samePort: true });
      }
    }
    await page.goto(appUrl(server, "intro=skip&view=jarvis"));
    await expect(view.getByTestId("jarvis-intents")).toContainText("what time is it");

    // Nothing fits: no guess, just the closest command as a button.
    await input.fill("zzz qqq");
    await input.press("Enter");
    await expect(view.getByTestId("jarvis-suggestion").first()).toBeVisible();
  });
});
