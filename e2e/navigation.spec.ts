/**
 * e2e/navigation.spec.ts — Phase B: the eight destinations, ALL 24 legacy view deep links,
 * the unchanged Alt+1..0 shortcuts, chat staying mounted, dialog focus and narrow-screen overflow.
 */
import { test, expect, gotoApp, appUrl, showAllTools } from "./navigation-server";
import { trackLoads } from "./fixtures";

import { APP_VIEWS, destinationOf } from "../web/src/lib/views";

const DESTS = ["Home", "Chat", "Work", "Inbox", "Knowledge", "Activity", "Connections", "Settings"];
const SIMPLE = ["Home", "Chat", "Projects", "Vault Brain", "Connections", "Settings"];

/** The menu's top-level entries, without their Alt shortcut text. */
async function railNames(page: import("@playwright/test").Page): Promise<string[]> {
  const names = await page.getByRole("list", { name: "Destinations" }).locator(":scope > li > a").allTextContents();
  return names.map((n) => n.replace(/(⌥|Alt\+)\d/, "").trim());
}

test.describe("Simple view (a new user)", () => {
  test("the menu is six flat entries; Show all tools is remembered", async ({ page, server }) => {
    await gotoApp(page, server);
    expect(await railNames(page)).toEqual(SIMPLE);
    // Flat: no group that opens into more pages.
    await expect(page.locator("[data-testid^=nav-dest-], [data-testid^=nav-sub-]")).toHaveCount(0);
    await expect(page.getByTestId("nav-show-all")).toHaveText("Show all tools");
    await page.getByTestId("view-builds").click();
    await expect(page.getByTestId("view-builds")).toHaveAttribute("aria-current", "page");
    expect(await railNames(page)).toEqual(SIMPLE);

    await page.getByTestId("nav-show-all").click();
    expect(await railNames(page)).toEqual(DESTS);
    await expect(page.getByTestId("nav-show-all")).toHaveText("Simple view");
    await page.reload();
    await expect(page.getByTestId("nav-show-all")).toHaveText("Simple view");
    expect(await railNames(page)).toEqual(DESTS);
    // Back to Simple view, and that is remembered too.
    await page.getByTestId("nav-show-all").click();
    await page.reload();
    await expect(page.getByTestId("nav-show-all")).toHaveText("Show all tools");
    expect(await railNames(page)).toEqual(SIMPLE);
  });

  test("a page opened by link or shortcut shows as a seventh, marked entry", async ({ page, server }) => {
    await page.goto(appUrl(server, "intro=skip&view=pipeline"));
    await expect(page.locator("#vs-main-content")).not.toBeEmpty();
    expect(await railNames(page)).toEqual([...SIMPLE, "PipelineNot in menu"]);
    await expect(page.getByTestId("view-pipeline")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("nav-extra-tag")).toHaveCount(1);
    // Alt+3 is the Command Centre: it replaces the seventh entry.
    await page.keyboard.press("Alt+3");
    expect(await railNames(page)).toEqual([...SIMPLE, "Command CentreNot in menu"]);
    // Back on one of the six: the extra entry goes.
    await page.getByTestId("view-home").click();
    expect(await railNames(page)).toEqual(SIMPLE);
    // Home in Simple view links only to pages in the six: no stat tiles, and they come back with Show all tools.
    await expect(page.getByTestId("home-pickup")).toBeVisible();
    await expect(page.getByTestId("home-stat-builds")).toHaveCount(0);
    await page.getByTestId("nav-show-all").click();
    await expect(page.getByTestId("home-pickup")).toHaveCount(0);
    await expect(page.getByTestId("home-stat-builds")).toBeVisible();
  });

  test("phone width: the drawer holds the same six", async ({ page, server }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoApp(page, server);
    await page.getByTestId("nav-toggle").click();
    expect(await railNames(page)).toEqual(SIMPLE);
    for (const id of ["home", "chat", "builds", "brain", "connections", "settings"]) {
      const box = await page.getByTestId(`view-${id}`).boundingBox();
      expect(box, id).not.toBeNull();
      expect(box!.x + box!.width, `${id} right edge`).toBeLessThanOrEqual(390);
    }
  });
});

test.describe("destination navigation", () => {
  test.beforeEach(async ({ page }) => showAllTools(page));

  test("no menu label is cut short, the open Command Centre row included", async ({ page, server }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(appUrl(server, "intro=skip&view=command-centre"));
    await expect(page.getByTestId("view-command-centre")).toHaveAttribute("aria-current", "page");
    const cut = await page.locator(".vs-nav .vs-nav-text").evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => `${el.textContent} needs ${el.scrollWidth}px, has ${el.clientWidth}px`));
    expect(cut).toEqual([]);
    // The fit does not come from smaller text: every row, nested or not, has one size.
    const sizes = await page.locator(".vs-nav .vs-nav-item").evaluateAll((els) => [...new Set(els.map((el) => getComputedStyle(el).fontSize))]);
    expect(sizes).toHaveLength(1);
  });

  test("rail lists exactly the eight destinations; no empty Panels tool", async ({ page, server }) => {
    await gotoApp(page, server);
    expect(await railNames(page)).toEqual(DESTS);
    await page.getByTestId("nav-dest-work").click();
    await expect(page.getByTestId("nav-sub-work")).toBeVisible();
    await expect(page.getByTestId("view-pipeline")).toBeVisible();
    await expect(page.getByTestId("view-panels")).toHaveCount(0);
  });

  test("Desktop apps is hidden where it cannot run, and its direct link still opens", async ({ page, server }) => {
    // Answer as a server that is not on Windows would, whatever this machine is.
    await page.route("**/api/desktop-apps*", async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as Record<string, unknown>;
      await route.fulfill({ response: res, json: { ...body, supported: false } });
    });
    await gotoApp(page, server);
    await page.getByTestId("nav-dest-work").click();
    await expect(page.getByTestId("view-pipeline")).toBeVisible();
    await expect(page.getByTestId("view-desktop-apps")).toHaveCount(0);
    // Visibility only: the link opens the page and the menu shows where the user is.
    await page.goto(appUrl(server, "intro=skip&view=desktop-apps"));
    await expect(page.getByTestId("view-desktop-apps")).toHaveAttribute("aria-current", "page");
  });

  test("Desktop apps is in the menu where it can run", async ({ page, server }) => {
    await page.route("**/api/desktop-apps*", async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as Record<string, unknown>;
      await route.fulfill({ response: res, json: { ...body, supported: true } });
    });
    await gotoApp(page, server);
    await page.getByTestId("nav-dest-work").click();
    await expect(page.getByTestId("view-desktop-apps")).toBeVisible();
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
  test.beforeEach(async ({ page }) => showAllTools(page));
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
  test.beforeEach(async ({ page }) => showAllTools(page));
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
      const loaded = trackLoads(page);
      await page.goto(appUrl(server, `intro=skip&view=${view}`));
      await loaded();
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
