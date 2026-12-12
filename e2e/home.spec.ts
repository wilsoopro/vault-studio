/**
 * e2e/home.spec.ts — wave 1 acceptance, literally as PARITY.md words it:
 *   F1 data-home plugin loader + Panels view (and the symlink refusal),
 *   F2 vault.root + GET /api/notes/daily,
 *   #1 the opening intro (asset route, once per session, ?intro=skip),
 *   #2 Home greeting by timezone + displayName, and a dismissible
 *      SectionIntro on every view.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { APIRequestContext } from "@playwright/test";
import { test, expect, appUrl, openView, openSettings, openSettingsSection, closeSettings, type ServerHandle } from "./fixtures";

const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const helloFixture = path.join(fixturesDir, "plugins", "hello", "plugin.mjs");
const vaultFixture = path.join(fixturesDir, "vault");
const VIEWS = ["home", "chat", "command-centre", "builds", "panels", "brief", "brain", "ci-engine", "userscripts", "insights", "pipeline", "sessions", "calendar", "memory", "health", "services", "cli", "files"] as const;

function headers(server: ServerHandle): Record<string, string> {
  return { "x-vault-token": server.token };
}

/** Copy the hello fixture into <home>/plugins/hello. */
function installHello(server: ServerHandle): void {
  fs.mkdirSync(path.join(server.home, "plugins", "hello"), { recursive: true });
  fs.copyFileSync(helloFixture, path.join(server.home, "plugins", "hello", "plugin.mjs"));
}

/** Merge keys into the data home's config.json (boot.ts wrote the base). */
function patchConfig(server: ServerHandle, patch: Record<string, unknown>): void {
  const file = path.join(server.home, "config.json");
  const cur = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  fs.writeFileSync(file, JSON.stringify({ ...cur, ...patch }));
}

async function getJson(request: APIRequestContext, server: ServerHandle, p: string): Promise<{ status: number; body: unknown }> {
  const res = await request.get(`${server.baseURL}${p}`, { headers: headers(server) });
  return { status: res.status(), body: await res.json().catch(() => null) };
}

test.describe("F1: data-home plugins", () => {
  test("hello is listed and served; a symlinked evil plugin is not, and the log says so", async ({ server, request }) => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "vs-e2e-evil-"));
    try {
      fs.writeFileSync(path.join(outside, "plugin.mjs"), `export default { title: "Evil", mount(r) { r.get("/data", (_q, s) => s.json({ pwned: true })); } };`);
      installHello(server);
      fs.symlinkSync(outside, path.join(server.home, "plugins", "evil"), "dir");
      await server.restart();

      const cat = await getJson(request, server, "/api/plugins");
      expect(cat.status).toBe(200);
      const ids = (cat.body as { plugins: { id: string }[] }).plugins.map((p) => p.id);
      expect(cat.body).toMatchObject({ plugins: expect.arrayContaining([expect.objectContaining({ id: "hello" })]) });
      expect(ids).not.toContain("evil");
      expect((await getJson(request, server, "/api/plugins/hello/data")).status).toBe(200);
      expect((await getJson(request, server, "/api/plugins/evil/data")).status).toBe(404);
      expect(server.logs()).toContain("plugin rejected");
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  test("the Panels view renders hello in a sandboxed frame that cannot reach the API", async ({ page, server }) => {
    installHello(server);
    await server.restart();
    await page.goto(appUrl(server, "intro=skip&view=panels"));
    await expect(page.getByTestId("panels-view")).toBeVisible();
    await page.getByTestId("panel-tab-hello").click();
    const frameEl = page.getByTestId("panel-frame-hello");
    await expect(frameEl).toHaveAttribute("sandbox", "allow-scripts");
    // Data arrives through the host bridge.
    await expect(page.frameLocator("[data-testid=panel-frame-hello]").locator("#greeting")).toHaveText("Hello from the hello plugin.");
    // The panel's own fetch is blocked (opaque origin + CSP connect-src 'none').
    const frame = page.frames().find((f) => f.url().endsWith("/api/plugins/hello/panel"));
    expect(frame).toBeDefined();
    const direct = await frame!.evaluate(async () => {
      try {
        const r = await fetch("/api/config");
        return `reached ${r.status}`;
      } catch {
        return "blocked";
      }
    });
    expect(direct).toBe("blocked");
  });
});

test.describe("F2: vault.root + notes", () => {
  test("GET /api/notes/daily returns the fixture note; a vault outside workspaceRoots is refused", async ({ server, request }) => {
    patchConfig(server, { workspaceRoots: [server.root, fixturesDir], vault: { root: vaultFixture } });
    await server.restart();
    const note = await getJson(request, server, "/api/notes/daily?date=2026-10-09");
    expect(note.status).toBe(200);
    const firstLine = fs.readFileSync(path.join(vaultFixture, "2026-10-09.md"), "utf8").split("\n")[0]!;
    expect((note.body as { markdown: string }).markdown.startsWith(firstLine)).toBe(true);

    const cfg = (await getJson(request, server, "/api/config")).body as Record<string, unknown>;
    const res = await request.post(`${server.baseURL}/api/config`, {
      headers: { ...headers(server), "content-type": "application/json" },
      data: { ...cfg, vault: { root: os.tmpdir() } },
    });
    expect(res.status()).toBe(400);
  });
});

test.describe("#1: the opening intro", () => {
  test("GET /api/assets/intro/vault-open.webm is 404 when absent and 200 video/webm when present", async ({ server, request }) => {
    const url = `${server.baseURL}/api/assets/intro/vault-open.webm`;
    expect((await request.get(url, { headers: headers(server) })).status()).toBe(404);
    fs.mkdirSync(path.join(server.home, "intro"), { recursive: true });
    fs.writeFileSync(path.join(server.home, "intro", "vault-open.webm"), Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]));
    const res = await request.get(url, { headers: headers(server) });
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toBe("video/webm");
  });

  test("first load shows it and it is gone within 15 s; a reload in the same session never shows it", async ({ page, server }) => {
    await page.goto(appUrl(server, ""));
    await expect(page.getByTestId("vault-intro")).toBeVisible();
    await expect(page.getByTestId("vault-intro")).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId("home-view")).toBeVisible();

    await page.reload();
    await expect(page.getByTestId("home-view")).toBeVisible();
    await expect(page.getByTestId("vault-intro")).toHaveCount(0);
  });

  test("?intro=skip never shows it, even in a fresh session", async ({ browser, server }) => {
    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      await page.goto(appUrl(server, "intro=skip"));
      await expect(page.getByTestId("home-view")).toBeVisible();
      await expect(page.getByTestId("vault-intro")).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });
});

test.describe("Home: Setup X of 5", () => {
  test("counts the done steps from real state and opens the setup wizard", async ({ page, server }) => {
    await page.goto(appUrl(server, "intro=skip&view=home"));
    // The e2e home: folders set and setup finished; the demo provider, no test, no app.
    const bar = page.getByTestId("home-setup-bar");
    await expect(bar).toContainText("Setup 2 of 5");
    await expect(bar).toContainText("Next: choose your AI");
    await expect(page.getByTestId("home-setup-step-folders")).toHaveAttribute("data-done", "true");
    await expect(page.getByTestId("home-setup-step-safety")).toHaveAttribute("data-done", "true");
    await expect(page.getByTestId("home-setup-step-ai")).toHaveAttribute("data-done", "false");
    await expect(page.getByTestId("home-setup-step-sign-in")).toHaveAttribute("data-done", "false");
    await expect(page.getByTestId("home-setup-step-apps")).toHaveAttribute("data-done", "false");

    await bar.click();
    await expect(page.getByTestId("setup-wizard")).toBeVisible();
  });

  test("a setup never finished with the shipped safety level counts one step fewer", async ({ page, server }) => {
    fs.rmSync(path.join(server.home, "setup.json"), { force: true });
    const next = await server.restart();
    // setup=later is not a thing: close the wizard that opens on a fresh home.
    await page.goto(appUrl(next, "intro=skip&view=home"));
    await page.getByTestId("setup-close").click();
    await expect(page.getByTestId("home-setup-bar")).toContainText("Setup 1 of 5");
    await expect(page.getByTestId("home-setup-step-safety")).toHaveAttribute("data-done", "false");
  });
});

// A plain browser context has no stored menu choice, so it gets Simple view (what a new user sees).
test.describe("Home in Simple view", () => {
  for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    test(`one next step, one checklist, and nothing cut at ${vp.width} px`, async ({ browser, server }) => {
      const ctx = await browser.newContext({ viewport: vp });
      const page = await ctx.newPage();
      await page.goto(appUrl(server, "intro=skip&view=home"));
      const home = page.getByTestId("home-view");
      await expect(home).toBeVisible();
      await expect(page.getByTestId("home-setup-bar")).toBeVisible();

      // Setup is not finished (the demo AI): the hero says so in one line.
      await expect(page.getByTestId("home-next-line")).toHaveText("Finish setup, then start your first chat.");
      await expect(page.getByTestId("home-primary")).toHaveText("Continue setup");
      await expect(page.getByTestId("home-open-projects")).toHaveText("Open Projects");
      await expect(page.getByTestId("home-ai-line")).toContainText("Chat has no real AI yet.");
      await expect(page.getByTestId("home-setup-ai")).toHaveText("Set up your AI");

      // Gone in Simple view: the top strip, the second checklist, the workflow strip, the old words.
      await expect(page.getByTestId("home-strip")).toHaveCount(0);
      await expect(page.getByTestId("get-started")).toHaveCount(0);
      await expect(page.getByRole("navigation", { name: "Workspace workflow" })).toHaveCount(0);
      await expect(home).not.toContainText("Connect an agent");
      await expect(home).not.toContainText("Review builds");
      await expect(home).not.toContainText("Claude Code");

      // Under the Setup bar there is only the recent-chats list, empty for a new user.
      await expect(page.getByTestId("home-pickup")).toContainText("Pick up where you left off");
      await expect(page.getByTestId("home-pickup-empty")).toHaveText("Your chats will show here.");
      for (const id of ["home-stat-sessions", "home-stat-builds", "home-stat-automation", "home-stat-lessons", "section-intro-home", "home-setup", "home-inbox", "home-simple-note"]) {
        await expect(page.getByTestId(id), id).toHaveCount(0);
      }
      await expect(page.getByRole("region", { name: "Today's inbox" })).toHaveCount(0);
      await expect(home).not.toContainText("not in the Simple menu");

      // Nothing is cut: no sideways scroll, the two hero buttons share one row and stay on screen.
      const m = await page.evaluate(() => {
        const box = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.getBoundingClientRect();
        const a = box("home-primary");
        const b = box("home-open-projects");
        const view = document.querySelector<HTMLElement>('[data-testid="home-view"]')!;
        return { over: view.scrollWidth - view.clientWidth, sameRow: Math.abs(a.top - b.top) < 2, right: b.right, width: window.innerWidth };
      });
      expect(m.over, JSON.stringify(m)).toBeLessThanOrEqual(1);
      expect(m.sameRow, JSON.stringify(m)).toBe(true);
      expect(m.right, JSON.stringify(m)).toBeLessThanOrEqual(m.width);

      await page.getByTestId("home-primary").click();
      await expect(page.getByTestId("setup-wizard")).toBeVisible();
      await ctx.close();
    });
  }

  test("recent chats: the newest five as rows, and a row opens its chat", async ({ browser, server, request }) => {
    for (let i = 1; i <= 6; i++) {
      const made = await request.post(`${server.baseURL}/api/sessions`, { headers: headers(server), data: { title: `Trip plan ${i}`, provider: "mock", model: "mock-small" } });
      expect(made.ok()).toBe(true);
    }
    const list = ((await getJson(request, server, "/api/sessions")).body as { sessions: { id: string; updatedAt: number }[] }).sessions;
    const newest = [...list].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 5).map((s) => s.id);

    for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
      const ctx = await browser.newContext({ viewport: vp });
      const page = await ctx.newPage();
      await page.goto(appUrl(server, "intro=skip&view=home"));
      const rows = page.getByTestId("home-pickup-chat");
      await expect(rows).toHaveCount(5);
      expect(await rows.evaluateAll((els) => els.map((el) => el.getAttribute("data-session-id")))).toEqual(newest);
      await expect(rows.first()).toContainText(/Trip plan \d/);
      await expect(rows.first().locator("time")).toHaveText(/^\d{2}:\d{2}$/);
      await expect(page.getByTestId("home-pickup-empty")).toHaveCount(0);
      // No project is chosen, so there is no project row; and nothing is wider than the screen.
      await expect(page.getByTestId("home-pickup-project")).toHaveCount(0);
      const over = await page.getByTestId("home-view").evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(over).toBeLessThanOrEqual(1);

      await rows.first().click();
      await expect(page.getByTestId("view-chat")).toHaveAttribute("aria-current", "page");
      await expect(page.locator(`[data-testid="session-row"][data-session-id="${newest[0]}"]`)).toHaveCount(1);
      await ctx.close();
    }
  });

  test("Show all tools keeps the full Home: tiles, intro, Set up row and inbox, and no recent-chats list", async ({ page, server }) => {
    await page.goto(appUrl(server, "intro=skip&view=home"));
    await expect(page.getByTestId("home-stat-sessions")).toBeVisible();
    await expect(page.getByTestId("section-intro-home")).toBeVisible();
    await expect(page.getByTestId("home-setup")).toBeVisible();
    await expect(page.getByRole("region", { name: "Today's inbox" })).toBeVisible();
    await expect(page.getByTestId("home-pickup")).toHaveCount(0);
  });

  test("Show all tools keeps the strip, Get started and the workflow strip", async ({ page, server }) => {
    await page.goto(appUrl(server, "intro=skip&view=home"));
    await expect(page.getByTestId("home-strip")).toBeVisible();
    await expect(page.getByTestId("get-started")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Workspace workflow" })).toBeVisible();
    await expect(page.getByTestId("home-primary")).toHaveText("Continue setup");
  });
});

test.describe("#2: Home + SectionIntro", () => {
  test("at 08:00 in Asia/Singapore the greeting is 'Good morning, Test User.' and today's agenda shows", async ({ page, server }) => {
    patchConfig(server, { displayName: "Test User", timezone: "Asia/Singapore", workspaceRoots: [server.root, fixturesDir], vault: { root: vaultFixture } });
    await server.restart();
    // 08:00 Singapore (UTC+8, no DST) = 00:00 UTC on the fixture note's date.
    await page.clock.setFixedTime(new Date("2026-10-09T00:00:00Z"));
    await page.goto(appUrl(server, "intro=skip"));
    await expect(page.getByTestId("home-greeting")).toHaveText("Good morning, Test User.");
    await expect(page.getByTestId("home-agenda")).toContainText("Team stand-up");
  });

  test("every view has its intro; a dismissal survives a reload and Settings restores it", async ({ page, server }) => {
    await page.goto(appUrl(server, "intro=skip"));
    await expect(page.getByTestId("home-view")).toBeVisible();
    for (const v of VIEWS) {
      // Phase B: views live under destinations (openView expands them). Panels
      // has no rail link when no plugin is installed, so reach it by deep link.
      if (v === "panels") await page.goto(appUrl(server, "intro=skip&view=panels"));
      else await openView(page, v);
      await expect(page.getByTestId(`section-intro-${v}`)).toBeVisible();
    }

    await openView(page, "home");
    await page.getByTestId("section-intro-home-dismiss").click();
    await expect(page.getByTestId("section-intro-home")).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("home-view")).toBeVisible();
    await expect(page.getByTestId("section-intro-home")).toHaveCount(0);
    await expect(page.getByTestId("section-intro-home-restore")).toBeVisible();

    // The restore control is on the Settings page now (not a dialog).
    await openSettings(page);
    await openSettingsSection(page, "notes");
    await page.getByTestId("home-restore-intros").click();
    await closeSettings(page);
    await openView(page, "home");
    await expect(page.getByTestId("section-intro-home")).toBeVisible();
  });
});

test.describe("review m5: the phone topbar is not clipped", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  // Wave 7: the views and the overlays moved from the topbar (and its More
  // menu) into the navigation rail, which is a drawer on a phone. The check
  // is the same and covers MORE controls: every view link and every overlay
  // button (Automations, Lessons, Usage, Settings) is fully on screen once
  // the drawer is open, and nothing in the topbar or the drawer scrolls
  // sideways. (Before: views + More + Settings in the topbar.)
  // Phase B (2026-10-24): the views and overlays moved into the navigation
  // rail, which is a modal drawer on a phone. The layout feature is unchanged
  // and still meaningful here: every topbar control is fully on screen, the
  // drawer opens and shows the eight destinations, and nothing scrolls
  // sideways. The old "every view link visible at once" is superseded by
  // navigation.spec.ts (narrow screens) — nested views now expand under their
  // destination rather than all showing in one flat list.
  test("every view link and topbar control is fully on screen; the Menu drawer opens the rest", async ({ page, server }) => {
    const DESTS = ["view-home", "view-chat", "nav-dest-work", "nav-dest-inbox", "nav-dest-knowledge", "nav-dest-activity", "view-connections", "view-settings"];
    for (const view of ["home", "chat"] as const) {
      await page.goto(appUrl(server, `intro=skip&view=${view}`));
      await expect(page.getByTestId(`view-${view}`)).toHaveAttribute("aria-current", "page");
      const topbar = ["nav-toggle", "theme-toggle", "palette-button", ...(view === "chat" ? ["sidebar-toggle", "layout-1", "layout-2", "layout-4"] : [])];
      const inBounds = async (id: string, where: string) => {
        const box = await page.getByTestId(id).boundingBox();
        expect(box, `${where}: ${id}`).not.toBeNull();
        expect(box!.x, `${where}: ${id} left edge`).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width, `${where}: ${id} right edge`).toBeLessThanOrEqual(390);
      };
      for (const id of topbar) await inBounds(id, view);
      // Closed, the drawer is off screen and unreachable.
      await expect(page.getByTestId("view-switch")).toBeHidden();
      await page.getByTestId("nav-toggle").click();
      await expect(page.getByTestId("nav-rail")).toHaveAttribute("role", "dialog");
      // The eight destinations are all on screen in the drawer.
      for (const id of DESTS) {
        await page.getByTestId(id).scrollIntoViewIfNeeded();
        await inBounds(id, `${view} drawer`);
      }
      // No sideways scroller hides anything either.
      const hidden = await page.evaluate(() =>
        [...document.querySelectorAll(".vs-topbar, .vs-topbar-nav, .vs-topbar-tools, [data-testid=view-switch], [data-testid=nav-rail]")].filter((el) => el.scrollWidth > el.clientWidth + 1).length,
      );
      expect(hidden, view).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), view).toBeLessThanOrEqual(390);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("view-switch")).toBeHidden();
    }

    // Choosing a destination closes the drawer and shows that view.
    await page.getByTestId("nav-toggle").click();
    await expect(page.getByTestId("nav-rail")).toHaveAttribute("role", "dialog");
    await page.getByTestId("view-settings").click();
    await expect(page.getByTestId("settings-page")).toBeVisible();
    await expect(page.getByTestId("view-switch")).toBeHidden();
  });

  // Phase B: the phone navigation rail is still a modal dialog. Focus goes in
  // (to the current destination), Tab stays in, the background is inert, and
  // Escape / the close button / the backdrop all close it and return focus to
  // Menu. (The old-shell "every view link" list and the settings-button
  // overlay are gone; navigation.spec.ts covers the destination model.)
  test("the navigation drawer behaves like a modal dialog from the keyboard", async ({ page, server }) => {
    await page.goto(appUrl(server, "intro=skip&view=home"));
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
    const inDrawer = () => page.evaluate(() => Boolean(document.activeElement?.closest("[data-testid=nav-rail]")));
    const inert = (sel: string) => page.evaluate((s) => document.querySelector(s)?.closest("[inert]") !== null, sel);
    const toggle = page.getByTestId("nav-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("nav-rail")).toHaveAttribute("aria-modal", "true");
    await expect(page.getByTestId("nav-rail")).toHaveAccessibleName(/navigation/i);
    // Focus lands on the current destination's link.
    await expect.poll(focused).toBe("view-home");
    // Background is inert while it is open.
    for (const sel of ["[data-testid=home-view]", "[data-testid=theme-toggle]", "[data-testid=nav-toggle]"]) expect(await inert(sel), sel).toBe(true);
    // Tab and Shift+Tab stay inside.
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press("Tab");
      expect(await inDrawer(), `tab ${i}`).toBe(true);
    }
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press("Shift+Tab");
      expect(await inDrawer(), `shift+tab ${i}`).toBe(true);
    }
    // Escape closes it and returns focus to Menu; the background is live again.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("view-switch")).toBeHidden();
    await expect.poll(focused).toBe("nav-toggle");
    expect(await inert("[data-testid=home-view]")).toBe(false);
    // The close button and the backdrop do the same.
    await toggle.click();
    await page.getByTestId("nav-close").click();
    await expect(page.getByTestId("view-switch")).toBeHidden();
    await expect.poll(focused).toBe("nav-toggle");
    await toggle.click();
    await page.getByTestId("nav-backdrop").click({ position: { x: 370, y: 400 } });
    await expect(page.getByTestId("view-switch")).toBeHidden();
    await expect.poll(focused).toBe("nav-toggle");
    // Enter on a destination link switches the view and closes the drawer.
    await toggle.click();
    await page.getByTestId("view-chat").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("chat-view")).toBeVisible();
    await expect(page.getByTestId("view-chat")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("view-switch")).toBeHidden();
  });
});
