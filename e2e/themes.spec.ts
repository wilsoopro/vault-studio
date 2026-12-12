/**
 * e2e/themes.spec.ts — colour themes, chat polish and the phone layout.
 *
 * Themes are CSS custom properties keyed by <html data-theme>, chosen in
 * Settings → Appearance (or cycled by the topbar button) and persisted per
 * browser in localStorage, with prefers-color-scheme as the first-run default.
 * The colour assertions read COMPUTED styles, so they prove the palette really
 * applied, not just that the attribute changed.
 */
import { test, expect, gotoApp, appUrl, openSettings, openSettingsTab, closeSettings } from "./fixtures";

const NORD_BG = "rgb(46, 52, 64)"; // --bg in [data-theme="nord"] (#2e3440)
const LIGHT_BG = "rgb(255, 255, 255)"; // --bg in [data-theme="light"]

test.describe("themes", () => {
  test("Settings picker applies a theme, it persists across reload, the topbar cycles", async ({ page, server }) => {
    await gotoApp(page, server);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    await openSettings(page);
    await openSettingsTab(page, "look");
    const picker = page.getByTestId("theme-picker");
    await expect(picker).toBeVisible();
    await picker.getByTestId("theme-option-nord").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "nord");
    await expect(picker.getByRole("radio", { name: /Nord/ })).toBeChecked();
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(NORD_BG);

    // Persisted per browser: a reload keeps Nord. (Settings is a page now;
    // leave it for a chat view so the sidebar is present after the reload.)
    await closeSettings(page);
    await page.reload();
    await page.getByTestId("sidebar").waitFor({ state: "visible" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "nord");
    expect(await page.evaluate(() => localStorage.getItem("vault-studio.theme"))).toBe("nord");

    // The topbar button cycles to the next theme in picker order.
    await page.getByTestId("theme-toggle").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "high-contrast");
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(0, 0, 0)");
  });

  test("first run follows prefers-color-scheme", async ({ browser, server }) => {
    for (const [scheme, want, bg] of [
      ["light", "light", LIGHT_BG],
      ["dark", "dark", "rgb(14, 17, 22)"],
    ] as const) {
      const ctx = await browser.newContext({ colorScheme: scheme });
      const page = await ctx.newPage();
      await gotoApp(page, server);
      await expect(page.locator("html")).toHaveAttribute("data-theme", want);
      expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(bg);
      await ctx.close();
    }
  });
});

test.describe("chat polish", () => {
  test("code blocks get a header with a working copy button; yolo is warning-coloured", async ({ page, server, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await gotoApp(page, server);
    await page.getByTestId("composer-input").fill("Here you go:\n\n```ts\nconst answer = 42;\n```");
    await page.getByTestId("send-button").click();
    const block = page.getByTestId("assistant-message").locator(".vs-code");
    await expect(block).toBeVisible();
    // Wait for the stream to finish: a streaming re-render replaces the HTML.
    await expect(page.getByTestId("send-button")).toBeVisible();
    await expect(block.locator("pre")).toContainText("const answer = 42;");
    await expect(block.locator(".vs-code-lang")).toHaveText("ts");
    const copy = block.locator(".vs-code-copy");
    await expect(copy).toHaveAccessibleName(/copy code/i);
    await copy.click();
    await expect(copy).toHaveText("Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("const answer = 42;");
    // Highlighting survives an unrelated re-render (the pane's mousedown).
    await expect(block.locator("pre.shiki")).toBeVisible();
    await page.getByTestId("composer-input").click();
    await expect(block.locator("pre.shiki")).toBeVisible();

    // Role label + timestamp on both sides of the conversation.
    await expect(page.getByTestId("message-meta").first()).toContainText("You");
    await expect(page.locator("[data-testid=message-meta] time").first()).toBeVisible();

    // The YOLO row of the approval menu always reads in the theme's warning colour.
    await page.getByTestId("approval-mode").click();
    await page.getByTestId("approval-more").click();
    await expect(page.getByTestId("approval-yolo")).toBeVisible();
    const colours = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--warn)";
      document.body.appendChild(probe);
      const warn = getComputedStyle(probe).color;
      probe.remove();
      const yolo = document.querySelector("[data-testid=approval-yolo]");
      return { warn, yolo: yolo ? getComputedStyle(yolo).color : "" };
    });
    expect(colours.yolo).toBe(colours.warn);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("approval-panel")).toHaveCount(0);
  });
});

test.describe("phone layout", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the sidebar collapses to a drawer and the composer fits 390px", async ({ page, server }) => {
    await page.goto(appUrl(server));
    await page.getByTestId("composer-input").waitFor({ state: "visible" });

    // Collapsed: the drawer is off-canvas and not reachable.
    await expect(page.getByTestId("sidebar")).toBeHidden();
    const toggle = page.getByTestId("sidebar-toggle");
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    // Nothing overflows sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const box = await page.getByTestId("composer-input").boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true);
    await expect(page.getByTestId("send-button")).toBeInViewport();

    // Open the drawer, then close it with Escape.
    await toggle.click();
    await expect(page.getByTestId("sidebar")).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("sidebar")).toBeHidden();

    // Picking a session from the drawer opens it and closes the drawer.
    await page.getByTestId("composer-input").fill("hello from my phone");
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("assistant-message")).toContainText("echo: hello from my phone");
    await toggle.click();
    await page.getByTestId("session-row").first().click();
    await expect(page.getByTestId("sidebar")).toBeHidden();

    // Two panes stack vertically instead of squeezing side by side.
    await page.getByTestId("layout-2").click();
    const panes = page.getByTestId("chat-pane");
    await expect(panes).toHaveCount(2);
    const [a, b] = [await panes.nth(0).boundingBox(), await panes.nth(1).boundingBox()];
    expect(a && b && b.y >= a.y + a.height - 1).toBe(true);
  });

  test("the drawer is a modal: focus moves in, background is inert, focus returns", async ({ page, server }) => {
    await page.goto(appUrl(server));
    await page.getByTestId("composer-input").waitFor({ state: "visible" });
    const toggle = page.getByTestId("sidebar-toggle");
    const sidebar = page.getByTestId("sidebar");
    const focusInDrawer = () => page.evaluate(() => Boolean(document.activeElement?.closest("[data-testid=sidebar]")));
    const toggleFocused = () => page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "sidebar-toggle");
    const inert = (sel: string) => page.evaluate((s) => document.querySelector(s)?.closest("[inert]") !== null, sel);

    // Closed: not a dialog, nothing inert.
    await expect(sidebar).not.toHaveAttribute("role", "dialog");
    expect(await inert("[data-testid=composer-input]")).toBe(false);

    // Open: a labelled modal dialog with focus inside it, background inert.
    await toggle.click();
    await expect(sidebar).toHaveAttribute("role", "dialog");
    await expect(sidebar).toHaveAttribute("aria-modal", "true");
    await expect(sidebar).toHaveAccessibleName(/sessions/i);
    await expect.poll(focusInDrawer).toBe(true);
    for (const sel of ["[data-testid=composer-input]", "[data-testid=pane-grid]", "[data-testid=view-switch]", "[data-testid=settings-button]"]) {
      expect(await inert(sel), `${sel} inert`).toBe(true);
    }
    expect(await inert("[data-testid=new-session]")).toBe(false);
    // Tab stays in the drawer: the inert background is skipped.
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      expect(await focusInDrawer(), `tab ${i}`).toBe(true);
    }

    // Escape closes it and returns focus to the menu button; background live again.
    await page.keyboard.press("Escape");
    await expect(sidebar).toBeHidden();
    await expect.poll(toggleFocused).toBe(true);
    expect(await inert("[data-testid=composer-input]")).toBe(false);

    // Backdrop click: same focus return.
    await toggle.click();
    await expect.poll(focusInDrawer).toBe(true);
    await page.getByTestId("sidebar-backdrop").click({ position: { x: 380, y: 400 } });
    await expect(sidebar).toBeHidden();
    await expect.poll(toggleFocused).toBe(true);

    // "+ New session" from the keyboard: focus returns (does not drop to body).
    await toggle.click();
    await page.getByTestId("new-session").focus();
    await page.keyboard.press("Enter");
    await expect(sidebar).toBeHidden();
    await expect.poll(toggleFocused).toBe(true);

    // Choosing a session: same.
    await toggle.click();
    await page.getByTestId("session-row").first().click();
    await expect(sidebar).toBeHidden();
    await expect.poll(toggleFocused).toBe(true);

    // One Escape closes one layer: Settings opened from the drawer closes
    // first, the drawer stays open; the next Escape closes the drawer.
    await toggle.click();
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("settings-page")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-page")).toBeHidden();
    await expect(sidebar).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sidebar).toBeHidden();
    await expect.poll(toggleFocused).toBe(true);
  });
});

test.describe("escape layers", () => {
  test("Escape typed into a Settings field keeps Settings open with the draft intact", async ({ page, server }) => {
    await gotoApp(page, server);
    await openSettings(page);
    await openSettingsTab(page, "tools", true);
    // A provider API key being typed: Escape must not discard it.
    const key = page.getByTestId("provider-anthropic-apiKey");
    await key.fill("sk-draft-not-saved");
    await key.press("Escape");
    await expect(page.getByTestId("settings-page")).toBeVisible();
    await expect(key).toHaveValue("sk-draft-not-saved");
    await expect(key).toBeFocused();
    // Phase B: Settings is a page, not a dialog, so there is no "Escape closes
    // Settings" behaviour any more. A further Escape does not navigate away
    // and the draft survives.
    await key.press("Escape");
    await expect(page.getByTestId("settings-page")).toBeVisible();
    await expect(key).toHaveValue("sk-draft-not-saved");
  });

  test("one Escape closes the palette only, the next does not close Settings", async ({ page, server }) => {
    await gotoApp(page, server);
    await openSettings(page);
    await expect(page.getByTestId("settings-page")).toBeVisible();
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: /command palette/i });
    await expect(palette).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();
    await expect(page.getByTestId("settings-page")).toBeVisible();
    // Phase B: Settings is a page, so the next Escape has no layer to close.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-page")).toBeVisible();
  });
});

test.describe("error announcements", () => {
  test("a live error is an alert; the same error restored from history is not", async ({ page, server }) => {
    await gotoApp(page, server);
    await page.getByTestId("composer-input").fill("MOCK_ERROR the backend said no");
    await page.getByTestId("send-button").click();
    const err = page.getByTestId("error-item");
    await expect(err).toContainText("the backend said no");
    await expect(err).toHaveAttribute("role", "alert");

    await page.reload();
    await page.getByTestId("sidebar").waitFor({ state: "visible" });
    await page.getByTestId("session-row").first().click();
    await expect(err).toContainText("the backend said no");
    await expect(err).not.toHaveAttribute("role", "alert");
  });
});
