/**
 * e2e/automations-pkg-c.spec.ts — edition 3 (package C) in the browser:
 *  - Services: a win32-only entry on a non-Windows host sits under "Not
 *    available here" with the "Windows only" badge and the sentence
 *    "Windows only — open the Vault on your Windows computer.", and offers no
 *    Start; a cross-platform entry sits under "Available" with a :port chip
 *    and no Open link while nothing listens.
 *  - The quick-launch dock on Home lists the quickLaunch commands (a Windows
 *    one disabled) and carries no Voice commands button.
 *  - The Voice commands button (top bar, when turned on) never overlaps the
 *    dock at 1280 px or 390 px, by bounding boxes.
 *  - Command Centre: the services card counts the Windows-only tile, and the
 *    jarvis card is wired.
 *  - Automations > Legacy commands: the Windows command shows its badge and a
 *    disabled Run.
 *  - Phone width: the Services page does not scroll sideways.
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect, appUrl, type ServerHandle } from "./fixtures";
import { ADVANCED_KEY } from "../web/src/lib/views";

const WINDOWS_NOTE = "Windows only — open the Vault on your Windows computer.";

/** The dock is on Home with "Show all tools" only; a plain browser context starts in Simple view. */
async function showAllTools(page: Page): Promise<void> {
  await page.addInitScript((key) => window.localStorage.setItem(key, "1"), ADVANCED_KEY);
}

function seed(server: ServerHandle): void {
  fs.writeFileSync(
    path.join(server.home, "services.json"),
    JSON.stringify({
      services: [
        { id: "laptop-hud", label: "Laptop HUD", description: "A desktop agent on the Windows laptop.", port: 1, argv: ["powershell", "-NoProfile", "-File", "launch.ps1"], platforms: ["win32"] },
        { id: "laptop-probe", label: "Laptop REST", description: "Probe only, laptop only.", port: 2, platforms: ["win32"] },
        { id: "anywhere", label: "Anywhere app", description: "Probe only, any OS.", port: 3 },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(server.home, "commands.json"),
    JSON.stringify({
      commands: [
        { id: "agenda", label: "Daily agenda", description: "Prints hi.", argv: ["echo", "hi"], quickLaunch: true },
        { id: "win-only", label: "Windows script", argv: ["powershell", "-NoProfile", "-File", "x.ps1"], platforms: ["win32"], quickLaunch: true },
        { id: "not-docked", label: "Not docked", argv: ["git", "status"] },
      ],
    }),
  );
}

test.describe("package C: PC automations and service tiles", () => {
  test.skip(process.platform === "win32", "the Windows-only gating is what this spec checks");

  test("Services: a win32 entry reads Windows only, grouped Not available here, with no Start", async ({ page, server }) => {
    seed(server);
    await page.goto(appUrl(server, "intro=skip&view=services"));
    await expect(page.getByTestId("services-view")).toBeVisible();
    const elsewhere = page.getByTestId("services-group-elsewhere");
    await expect(elsewhere).toContainText("Not available here");
    for (const id of ["laptop-hud", "laptop-probe"]) {
      const tile = elsewhere.locator(`[data-testid="service-tile"][data-id="${id}"]`);
      await expect(tile).toHaveAttribute("data-state", "blocked");
      await expect(tile.getByTestId("service-only")).toHaveText("Windows only");
      await expect(tile.getByTestId("service-only-note")).toHaveText(WINDOWS_NOTE);
      await expect(tile.getByTestId("service-start")).toHaveCount(0);
      await expect(tile.getByTestId("service-open")).toHaveCount(0);
    }
    const any = page.getByTestId("services-group-available").locator('[data-testid="service-tile"][data-id="anywhere"]');
    await expect(any.getByTestId("service-port")).toHaveText(":3");
    await expect(any.getByTestId("service-open")).toHaveCount(0);
    await expect(page.getByTestId("services-group-running")).toHaveCount(0);
  });

  test("dock: quickLaunch commands (Windows one disabled), and no Voice commands button on it", async ({ page, server }) => {
    seed(server);
    await page.goto(appUrl(server, "intro=skip&view=home"));
    const dock = page.getByTestId("quick-launch-dock");
    await expect(dock).toBeVisible();
    await expect(dock.getByTestId("quick-launch-agenda")).toBeEnabled();
    await expect(dock.getByTestId("quick-launch-win-only")).toBeDisabled();
    await expect(dock.getByTestId("quick-launch-not-docked")).toHaveCount(0);
    // Voice commands has its own top-bar button (off for a new user); the dock carries commands only.
    await expect(dock.getByTestId("quick-launch-jarvis")).toHaveCount(0);
    await expect(page.getByTestId("jarvis-orb")).toHaveCount(0);
    // A Run goes through the saved-command route and reports back on the dock.
    await dock.getByTestId("quick-launch-agenda").click();
    await expect(dock.getByTestId("quick-launch-status")).toContainText("Daily agenda: finished");
  });

  // Home in Simple view ends with the recent chats: saved commands do not add a dock there.
  test("Simple view Home has no dock, even with saved commands", async ({ browser, server }) => {
    seed(server);
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(appUrl(server, "intro=skip&view=home"));
    await expect(page.getByTestId("home-pickup")).toBeVisible();
    await expect(page.getByTestId("quick-launch-dock")).toHaveCount(0);
    await ctx.close();
  });

  // Review m6: the Voice commands button never covers the dock. With Voice
  // commands turned on it sits in the top bar at every width. Screenshots go
  // to VS_SHOTS_DIR when set (review evidence only).
  for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    test(`dock and orb do not overlap at ${vp.width} px`, async ({ browser, server }) => {
      seed(server);
      const ctx = await browser.newContext({ viewport: vp });
      const page = await ctx.newPage();
      await showAllTools(page);
      await page.addInitScript(() => window.localStorage.setItem("vault-studio.jarvis", JSON.stringify({ orb: true, hotkey: true, voice: true })));
      await page.goto(appUrl(server, "intro=skip&view=home"));
      const dock = page.getByTestId("quick-launch-dock");
      await expect(dock.getByTestId("quick-launch-agenda")).toBeVisible();
      await dock.scrollIntoViewIfNeeded();
      const d = (await dock.boundingBox())!;
      const orb = page.getByTestId("jarvis-orb");
      await expect(orb).toBeVisible();
      const o = (await orb.boundingBox())!;
      const overlap = o.x < d.x + d.width && d.x < o.x + o.width && o.y < d.y + d.height && d.y < o.y + o.height;
      expect(overlap, `orb ${JSON.stringify(o)} vs dock ${JSON.stringify(d)}`).toBe(false);
      await orb.click();
      await expect(page.getByTestId("jarvis-overlay")).toBeVisible();
      await page.keyboard.press("Escape");
      // Every dock button is clickable (nothing on top of it).
      await dock.getByTestId("quick-launch-agenda").click({ trial: true, timeout: 3000 });
      const dir = process.env["VS_SHOTS_DIR"];
      if (dir) await page.screenshot({ path: path.join(dir, `dock-orb-${vp.width}.png`) });
      await ctx.close();
    });
  }

  // Polish fix 1: the dock reserves its own room at the foot of the view, so
  // scrolled to the end, the lowest card ends above the dock's top.
  for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    for (const v of [{ view: "home", testid: "home-view" }, { view: "command-centre", testid: "command-centre-view" }]) {
      test(`${v.view}: the last card is not under the dock at ${vp.width} px`, async ({ browser, server }) => {
        seed(server);
        const ctx = await browser.newContext({ viewport: vp });
        const page = await ctx.newPage();
        await showAllTools(page);
        await page.goto(appUrl(server, `intro=skip&view=${v.view}`));
        const dock = page.getByTestId("quick-launch-dock");
        await expect(dock.getByTestId("quick-launch-agenda")).toBeVisible();
        await expect(page.getByTestId(v.testid).locator(".vs-card").first()).toBeVisible();
        const m = await page.evaluate((tid) => {
          const view = document.querySelector<HTMLElement>(`[data-testid="${tid}"]`)!;
          view.scrollTop = view.scrollHeight;
          const d = document.querySelector<HTMLElement>('[data-testid="quick-launch-dock"]')!.getBoundingClientRect();
          const cards = Array.from(view.querySelectorAll<HTMLElement>(".vs-card"))
            .map((c) => c.getBoundingClientRect())
            .filter((r) => r.height > 0);
          return {
            lastBottom: Math.max(...cards.map((r) => r.bottom)),
            dockTop: d.top,
            dockBottom: d.bottom,
            viewBottom: view.getBoundingClientRect().bottom,
          };
        }, v.testid);
        // At the end of the scroll the lowest card ends at least 12px above the dock...
        expect(m.dockTop - m.lastBottom, JSON.stringify(m)).toBeGreaterThanOrEqual(12);
        // ...and the dock still floats off the bottom edge rather than being cut off.
        expect(m.viewBottom - m.dockBottom, JSON.stringify(m)).toBeGreaterThanOrEqual(11);
        await ctx.close();
      });
    }
  }

  test("Command Centre services card and Automations Legacy commands say Windows only", async ({ page, server }) => {
    seed(server);
    await page.goto(appUrl(server, "intro=skip&view=command-centre"));
    await expect(page.getByTestId("command-centre-view")).toBeVisible();
    await expect(page.getByTestId("quick-launch-dock")).toBeVisible();
    const card = page.getByTestId("cc-domain-services");
    await expect(card).toContainText("Services");
    await expect(card).toContainText("Windows only");
    await expect(page.getByTestId("cc-domain-status-services")).toHaveText("0 of 3 online");
    // The Voice commands card stays hidden while Voice commands is off in this browser.
    await expect(page.getByTestId("cc-domain-jarvis")).toHaveCount(0);
    await page.evaluate(() => window.localStorage.setItem("vault-studio.jarvis", JSON.stringify({ orb: true, hotkey: true, voice: true })));
    await page.reload();
    await expect(page.getByTestId("cc-domain-services")).toBeVisible();
    // Review m1: package B's jarvis.cardSummary() is wired into the Command Centre.
    await expect(page.getByTestId("cc-domain-jarvis")).toBeVisible();
    await expect(page.getByTestId("cc-domain-jarvis")).toContainText(/Desktop agent (offline|online)/);

    await page.getByTestId("automations-button").click();
    await expect(page.getByTestId("automations-page")).toBeVisible();
    const legacy = page.getByTestId("legacy-commands-section");
    await expect(legacy).toBeVisible();
    await expect(legacy.getByTestId("legacy-command-only-win-only")).toHaveText("Windows only");
    await expect(legacy.getByTestId("legacy-command-note-win-only")).toHaveText(WINDOWS_NOTE);
    await expect(legacy.getByTestId("legacy-command-run-win-only")).toBeDisabled();
    await expect(legacy.getByTestId("legacy-command-run-agenda")).toBeEnabled();
  });

  test("phone width: Services does not scroll sideways", async ({ browser, server }) => {
    seed(server);
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await page.goto(appUrl(server, "intro=skip&view=services"));
    await expect(page.getByTestId("service-tile").first()).toBeVisible();
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(over).toBeLessThanOrEqual(1);
    await ctx.close();
  });
});
