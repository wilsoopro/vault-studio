/**
 * e2e/recorder-assist.spec.ts — the workflow recorder reachable from the
 * Command Centre, set up in plain steps and explained in plain words; and
 * JARVIS understanding a request that matches no phrase (the mock model stands
 * in for the user's own), showing how it read the request, and asking before
 * it runs anything on the laptop.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, appUrl } from "./fixtures";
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

test.describe("jarvis understands", () => {
  test("a request in the user's own words is read, shown, and answered; a laptop command waits for a yes; an unknown one offers the closest", async ({ page, server }) => {
    await page.goto(appUrl(server, "intro=skip&view=jarvis"));
    const view = page.getByTestId("jarvis-view");
    const input = view.getByTestId("jarvis-input");
    await expect(view.getByTestId("jarvis-intents")).toContainText("what time is it");

    // No phrase matches these words; the model picks the command and JARVIS says how it read them.
    await input.fill("tell me the time please");
    await input.press("Enter");
    await expect(view.getByTestId("jarvis-understood").last()).toContainText("what time is it");
    await expect(view.getByTestId("jarvis-msg").filter({ hasText: /^It's / })).toBeVisible();

    // A command that would run on the laptop is never run on a guess: it asks first, and cancel drops it.
    await input.fill("could you bring up notepad for me");
    await input.press("Enter");
    await expect(view.getByTestId("jarvis-understood").last()).toContainText("open notepad");
    await expect(view.getByTestId("jarvis-confirm")).toBeVisible();
    await view.getByTestId("jarvis-cancel").click();
    await expect(view.getByTestId("jarvis-confirm")).toHaveCount(0);
    await expect(view.getByTestId("jarvis-feed")).toContainText(/cancel/i);

    // Nothing fits: no guess, just the closest command as a button.
    await input.fill("zzz qqq");
    await input.press("Enter");
    await expect(view.getByTestId("jarvis-suggestion").first()).toBeVisible();
  });
});
