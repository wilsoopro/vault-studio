/**
 * e2e/jarvis.spec.ts — Edition 3 (B): JARVIS in Vault Studio. The floating
 * orb opens the HUD overlay, a typed "what time is it" gets an answer, the
 * desktop agent (javas.py, Windows only) is reported offline in plain words
 * rather than as an error, a launch intent says it needs the laptop,
 * Ctrl+Alt+J toggles the overlay, a `vs:jarvis-open` event opens it, and the
 * JARVIS view and the Settings section render.
 */
import { test, expect, gotoApp, appUrl, openSettings, openSettingsTab, closeSettings } from "./fixtures";

test.describe("jarvis", () => {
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
    await expect(overlay.locator(".msg.desktop").filter({ hasText: "runs on your Windows laptop" })).toBeVisible();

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

    // Settings > JARVIS: hiding the orb takes effect at once.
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
    await page.goto(appUrl(server, "intro=skip&view=jarvis"));
    const view = page.getByTestId("jarvis-view");
    await expect(view.getByTestId("jarvis-boot")).toBeVisible();
    await view.getByTestId("jarvis-input").fill("what time is it");
    await view.getByTestId("jarvis-input").press("Enter");
    await expect(view.getByTestId("jarvis-msg").filter({ hasText: /^It's / })).toBeVisible({ timeout: 10_000 });
    const order = await view.locator(".jh-feed .msg").allInnerTexts();
    expect(order[0], order.join(" | ")).toMatch(/^J\.A\.R\.V\.I\.S online/);
    expect(order[1]).toBe("what time is it");
    expect(order[2]).toMatch(/^It's /);
    await ctx.close();
  });

  // Polish fix 4b: at phone width the side panel scrolls fully clear of the command bar.
  test("390 px: the COMMANDS heading and the whole side panel scroll clear of the command bar", async ({ browser, server }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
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
