/**
 * e2e/navigation.spec.ts — Phase B: the eight destinations, ALL 24 legacy view deep links,
 * the unchanged Alt+1..0 shortcuts, chat staying mounted, dialog focus and narrow-screen overflow.
 */
import { test, expect, gotoApp, appUrl } from "./navigation-server";

import { APP_VIEWS, destinationOf } from "../web/src/lib/views";

const DESTS = ["Home", "Chat", "Work", "Inbox", "Knowledge", "Activity", "Connections", "Settings"];

test.describe("destination navigation", () => {
  test("rail lists exactly the eight destinations; no empty Panels tool", async ({ page, server }) => {
    await gotoApp(page, server);
    const names = await page.getByRole("list", { name: "Destinations" }).locator(":scope > li > a").allTextContents();
    expect(names.map((n) => n.replace(/(⌥|Alt\+)\d/, "").trim())).toEqual(DESTS);
    await page.getByTestId("nav-dest-work").click();
    await expect(page.getByTestId("nav-sub-work")).toBeVisible();
    // Simple mode (the default) hides the expert tools until "Show all tools".
    await expect(page.getByTestId("view-pipeline")).toHaveCount(0);
    await page.getByTestId("nav-show-all").click();
    await expect(page.getByTestId("view-pipeline")).toBeVisible();
    await expect(page.getByTestId("view-panels")).toHaveCount(0);
  });

  test("legacy deep links still open, expanded under their destination", async ({ page, server }) => {
    await page.goto(appUrl(server, "intro=skip&view=pipeline"));
    await expect(page.getByTestId("view-pipeline")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("nav-dest-work")).toHaveAttribute("aria-current", "true");
    await page.goto(appUrl(server, "intro=skip&view=calendar"));
    await expect(page.getByTestId("nav-dest-inbox")).toHaveAttribute("aria-current", "true");
    await expect(page.getByTestId("view-calendar")).toHaveAttribute("aria-current", "page");
  });

  test("legacy Alt shortcuts still work and chat keeps its draft", async ({ page, server }) => {
    await gotoApp(page, server);
    await page.getByTestId("composer-input").fill("keep me");
    await page.keyboard.press("Alt+3");
    await expect(page.getByTestId("chat-view")).toBeHidden();
    await expect(page.getByTestId("view-command-centre")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("nav-dest-work")).toHaveAttribute("aria-current", "true");
    await page.keyboard.press("Alt+0");
    await expect(page.getByTestId("view-insights")).toHaveAttribute("aria-current", "page");
    await page.getByTestId("view-settings").click();
    await expect(page.getByTestId("settings-page")).toBeVisible();
    await expect(page.getByTestId("view-settings")).toHaveAttribute("aria-current", "page");
    await page.keyboard.press("Alt+2");
    await expect(page.getByTestId("chat-view")).toBeVisible();
    await expect(page.getByTestId("composer-input")).toHaveValue("keep me");
  });

  test("a destination returns to the nested tool last used there", async ({ page, server }) => {
    await gotoApp(page, server);
    await page.getByTestId("nav-dest-work").click();
    await page.getByTestId("view-builds").click();
    await page.keyboard.press("Alt+1");
    await page.getByTestId("nav-dest-work").click();
    await expect(page.getByTestId("view-builds")).toHaveAttribute("aria-current", "page");
  });

  test("dialog traps Tab, and returns focus to its opener on close", async ({ page, server }) => {
    await gotoApp(page, server);
    await page.getByTestId("nav-dest-activity").click();
    const opener = page.getByTestId("usage-button");
    await opener.focus();
    await opener.click();
    const dialog = page.getByTestId("usage-page");
    await expect(dialog).toBeVisible();
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press("Tab");
      expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    }
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press("Shift+Tab");
      expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    }
    await page.getByTestId("usage-close").click();
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
  });
});

test.describe("every view id deep link (desktop)", () => {
  for (const v of APP_VIEWS) {
    test(`?view=${v.id} opens under ${destinationOf(v.id).label}`, async ({ page, server }) => {
      await page.goto(appUrl(server, `intro=skip&view=${v.id}`));
      const dest = destinationOf(v.id);
      if (dest.views.length === 1) await expect(page.getByTestId(`view-${v.id}`)).toHaveAttribute("aria-current", "page");
      else {
        await expect(page.getByTestId(`nav-dest-${dest.id}`)).toHaveAttribute("aria-current", "true");
        // Panels is deliberately not offered when no plugin exists; the deep link still opens it.
        if (v.id !== "panels") await expect(page.getByTestId(`view-${v.id}`)).toHaveAttribute("aria-current", "page");
      }
      await expect(page.locator("#vs-main-content")).not.toBeEmpty();
    });
  }
});

test.describe("each destination from the rail", () => {
  for (const d of ["home", "chat", "work", "inbox", "knowledge", "activity", "connections", "settings"] as const) {
    test(`${d} lands on one of its views`, async ({ page, server }) => {
      await page.goto(appUrl(server, "intro=skip&view=home"));
      const single = ["home", "chat", "connections", "settings"].includes(d);
      await page.getByTestId(single ? `view-${d}` : `nav-dest-${d}`).click();
      const v = new URL(page.url()).searchParams.get("view")!;
      expect(destinationOf(v as never).id).toBe(d);
    });
  }
});

test.describe("narrow screens", () => {
  test.use({ viewport: { width: 390, height: 800 } });
  for (const view of APP_VIEWS.map((v) => v.id)) {
    test(`no horizontal overflow: ${view}`, async ({ page, server }) => {
      await page.goto(appUrl(server, `intro=skip&view=${view}`));
      await page.waitForTimeout(800);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(over).toBeLessThanOrEqual(0);
      const wide = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("main *")].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1 && getComputedStyle(e).position !== "fixed" && !e.closest("[style*='overflow']")).length);
      expect(wide, "elements poking past the viewport").toBe(0);
    });
  }

  test("Settings dialog fits the phone screen", async ({ page, server }) => {
    await gotoApp(page, server);
    await page.getByTestId("nav-toggle").click();
    await page.getByTestId("view-settings").click();
    await expect(page.getByTestId("settings-page")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
});
