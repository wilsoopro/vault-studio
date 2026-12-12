/**
 * e2e/jarvis.spec.ts — Edition 3 (B): JARVIS in Vault Studio. Voice commands
 * is off for a new user (no button, no hotkey) until one switch in Settings
 * turns it on; its button then sits in the top bar and covers nothing. The
 * button opens the HUD overlay, a typed "what time is it" gets an answer, the
 * desktop agent (javas.py, Windows only) is reported offline in plain words
 * rather than as an error, a launch intent says it needs the laptop,
 * Ctrl+Alt+J toggles the overlay, a `vs:jarvis-open` event opens it, and the
 * JARVIS view and the Settings section render.
 */
import { test, expect, gotoApp, appUrl, openSettings, openSettingsTab, closeSettings, voiceCommandsOn } from "./fixtures";

test.describe("jarvis: a new user", () => {
  test("off means off: no menu entry, no overlay on the open event, one line on a direct link, no call to the server", async ({ page, server }) => {
    const calls: string[] = [];
    page.on("request", (r) => {
      const p = new URL(r.url()).pathname;
      if (p.startsWith("/api/jarvis") || p === "/api/assets/jarvis") calls.push(p);
    });

    // The menu (Show all tools, Work) does not offer the page.
    await page.goto(appUrl(server, "intro=skip&view=home"));
    await expect(page.getByTestId("home-view")).toBeVisible();
    await page.getByTestId("nav-dest-work").click();
    await expect(page.getByTestId("view-command-centre")).toBeVisible();
    await expect(page.getByTestId("view-jarvis")).toHaveCount(0);

    // Neither the event nor the hotkey opens the overlay.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("vs:jarvis-open")));
    await page.keyboard.press("Control+Alt+KeyJ");
    await expect(page.getByTestId("jarvis-overlay")).toHaveCount(0);

    // A direct link shows one plain line and a way to Settings, not the page.
    await page.goto(appUrl(server, "intro=skip&view=jarvis"));
    const off = page.getByTestId("voice-off");
    await expect(off).toBeVisible();
    await expect(off.locator("p")).toHaveText("Voice commands is turned off.");
    await expect(page.getByTestId("jarvis-view")).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("vs:jarvis-open")));
    await expect(page.getByTestId("jarvis-overlay")).toHaveCount(0);
    expect(calls).toEqual([]);

    // The button leads to the switch; turning it on shows the page at once.
    await off.getByTestId("voice-off-settings").click();
    const section = page.getByTestId("jarvis-settings");
    await expect(section).toBeVisible();
    await section.getByTestId("jarvis-pref-orb").check();
    await page.getByTestId("settings-close").click();
    await expect(page.getByTestId("jarvis-view")).toBeVisible();
    await expect(page.getByTestId("voice-off")).toHaveCount(0);
  });

  for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    test(`off until Settings turns it on; then one top-bar button that covers nothing at ${vp.width} px`, async ({ page, server }) => {
      await page.setViewportSize(vp);
      await page.goto(appUrl(server, "intro=skip&view=home"));
      await expect(page.getByTestId("home-view")).toBeVisible();
      await expect(page.getByTestId("jarvis-orb")).toHaveCount(0);
      await expect(page.getByTestId("quick-launch-dock")).toHaveCount(0);
      await page.keyboard.press("Control+Alt+KeyJ");
      await expect(page.getByTestId("jarvis-overlay")).toHaveCount(0);

      // By link, not the menu: at 390 px the menu is a drawer.
      await page.goto(appUrl(server, "intro=skip&view=settings"));
      await page.getByTestId("settings-page").waitFor({ state: "visible" });
      await openSettingsTab(page, "assistant", true);
      const section = page.getByTestId("jarvis-settings");
      await expect(section.getByTestId("jarvis-pref-orb")).not.toBeChecked();
      await expect(section.getByTestId("jarvis-pref-help")).toHaveText("Adds a Voice commands button to the top bar.");
      await expect(section.getByTestId("jarvis-pref-hotkey")).toHaveCount(0);
      await section.getByTestId("jarvis-pref-orb").check();
      await expect(section.getByTestId("jarvis-pref-hotkey")).toBeChecked();

      // The button lies wholly inside the top bar, so it cannot sit on a page's buttons.
      for (const view of ["home", "chat", "builds"]) {
        await page.goto(appUrl(server, `intro=skip&view=${view}`));
        const orb = page.getByTestId("jarvis-orb");
        await expect(orb).toBeVisible();
        const o = (await orb.boundingBox())!;
        const bar = (await page.locator("header.vs-topbar").boundingBox())!;
        expect(o.y >= bar.y && o.y + o.height <= bar.y + bar.height, `${view}: ${JSON.stringify({ o, bar })}`).toBe(true);
        expect(o.x >= 0 && o.x + o.width <= vp.width, `${view}: ${JSON.stringify(o)}`).toBe(true);
      }
      await expect(page.getByTestId("quick-launch-dock")).toHaveCount(0);
      await page.getByTestId("jarvis-orb").click();
      await expect(page.getByTestId("jarvis-overlay")).toBeVisible();
    });
  }
});

test.describe("jarvis", () => {
  test.beforeEach(async ({ page }) => {
    await voiceCommandsOn(page);
  });

  test("orb opens the HUD; a typed command answers; the desktop agent is offline in plain words", async ({ page, server }) => {
    await gotoApp(page, server);
    await page.getByTestId("jarvis-orb").click();
    const overlay = page.getByTestId("jarvis-overlay");
    await expect(overlay).toBeVisible();
    await expect(overlay.getByTestId("jarvis-agent-chip")).toHaveText(/Desktop agent offline/);
    await expect(overlay.getByTestId("jarvis-agent-chip")).toHaveAttribute("data-state", "offline");

    const input = overlay.getByTestId("jarvis-input");
    await input.fill("what time is it");
    await input.press("Enter");
    await expect(overlay.getByTestId("jarvis-msg").filter({ hasText: /^It's / })).toBeVisible();

    // A launch intent from the example set: honest, not an error.
    await input.fill("open notepad");
    await input.press("Enter");
    await expect(overlay.locator(".msg.desktop").filter({ hasText: "runs on your Windows computer" })).toBeVisible();

    // The recent log lists what was typed.
    await expect(overlay.getByTestId("jarvis-log")).toContainText("what time is it");

    await overlay.getByTestId("jarvis-close").click();
    await expect(overlay).toBeHidden();
    await expect(page.getByTestId("jarvis-orb")).toBeVisible();
  });

  test("Ctrl+Alt+J toggles the overlay; Escape closes it; vs:jarvis-open opens it", async ({ page, server }) => {
    await gotoApp(page, server);
    await page.keyboard.press("Control+Alt+KeyJ");
    await expect(page.getByTestId("jarvis-overlay")).toBeVisible();
    await page.keyboard.press("Control+Alt+KeyJ");
    await expect(page.getByTestId("jarvis-overlay")).toBeHidden();

    await page.evaluate(() => window.dispatchEvent(new CustomEvent("vs:jarvis-open")));
    await expect(page.getByTestId("jarvis-overlay")).toBeVisible();
    await page.getByTestId("jarvis-input").press("Escape");
    await expect(page.getByTestId("jarvis-overlay")).toBeHidden();
  });

  test("the JARVIS view and the Settings section", async ({ page, server }) => {
    await page.goto(appUrl(server, "intro=skip&view=jarvis"));
    const view = page.getByTestId("jarvis-view");
    await expect(view).toBeVisible();
    await expect(view.getByTestId("jarvis-intents")).toContainText("what time is it");
    // No orb on the JARVIS view itself.
    await expect(page.getByTestId("jarvis-orb")).toHaveCount(0);
    // "open files" switches the view.
    await view.getByTestId("jarvis-input").fill("open files");
    await view.getByTestId("jarvis-input").press("Enter");
    await expect(page.getByTestId("files-view")).toBeVisible();

    // Settings > Assistant > Advanced: turning Voice commands off takes effect at once.
    await openSettings(page);
    await openSettingsTab(page, "assistant", true);
    const section = page.getByTestId("jarvis-settings");
    await expect(section).toBeVisible();
    await section.getByTestId("jarvis-pref-orb").uncheck();
    await closeSettings(page);
    await expect(page.getByTestId("jarvis-orb")).toHaveCount(0);
  });

  // Polish fix 4a: with motion on, the boot screen plays (~1.6 s); a command
  // typed during it is held and answered after the greeting, never before.
  test("a command typed during the boot screen is answered after the greeting", async ({ browser, server }) => {
    const ctx = await browser.newContext({ reducedMotion: "no-preference" });
    const page = await ctx.newPage();
    await voiceCommandsOn(page);
    await page.goto(appUrl(server, "intro=skip&view=jarvis"));
    const view = page.getByTestId("jarvis-view");
    await expect(view.getByTestId("jarvis-boot")).toBeVisible();
    await view.getByTestId("jarvis-input").fill("what time is it");
    await view.getByTestId("jarvis-input").press("Enter");
    await expect(view.getByTestId("jarvis-msg").filter({ hasText: /^It's / })).toBeVisible({ timeout: 10_000 });
    const order = await view.locator(".jh-feed .msg").allInnerTexts();
    expect(order[0], order.join(" | ")).toMatch(/^Voice commands ready/);
    expect(order[1]).toBe("what time is it");
    expect(order[2]).toMatch(/^It's /);
    await ctx.close();
  });

  // Polish fix 4b: at phone width the side panel scrolls fully clear of the command bar.
  test("390 px: the COMMANDS heading and the whole side panel scroll clear of the command bar", async ({ browser, server }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await voiceCommandsOn(page);
    await page.goto(appUrl(server, "intro=skip&view=jarvis"));
    const view = page.getByTestId("jarvis-view");
    await expect(view.getByTestId("jarvis-intents")).toContainText("what time is it");
    const m = await page.evaluate(() => {
      const main = document.querySelector<HTMLElement>('[data-testid="jarvis-view"] .jh-main')!;
      const side = main.querySelector<HTMLElement>(".jh-side")!;
      const heading = side.querySelector<HTMLElement>("h3")!;
      const bar = document.querySelector<HTMLElement>('[data-testid="jarvis-view"] .jh-bar')!.getBoundingClientRect();
      // Bring the heading to the bottom edge of the scroll area: it must be wholly above the bar.
      heading.scrollIntoView({ block: "end" });
      const h = heading.getBoundingClientRect();
      main.scrollTop = main.scrollHeight;
      const last = side.lastElementChild!.getBoundingClientRect();
      return { headingBottom: h.bottom, lastBottom: last.bottom, barTop: bar.top, barH: bar.height, pad: parseFloat(getComputedStyle(side).paddingBottom) };
    });
    expect(m.pad, JSON.stringify(m)).toBeGreaterThanOrEqual(m.barH);
    expect(m.headingBottom, JSON.stringify(m)).toBeLessThanOrEqual(m.barTop);
    expect(m.lastBottom, JSON.stringify(m)).toBeLessThanOrEqual(m.barTop);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(over).toBeLessThanOrEqual(1);
    await ctx.close();
  });
});
