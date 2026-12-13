/**
 * e2e/wave7.spec.ts — wave 7 in a real browser:
 *   #16 the digest templates card (each creates a DISABLED job),
 *   #27 the read-only catalogue (plain-text read + copy),
 *   #26 the quick note and the daily split from Home,
 *   #30 the Matrix theme (rain behind black panels, neutral text, static
 *       under prefers-reduced-motion),
 *   the grouped navigation rail at 1280, 1440 and 390 px: nothing clipped,
 *   deep links, Alt shortcuts, collapse, landmarks.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { test, expect, appUrl, openOverlay, voiceCommandsOn, type ServerHandle } from "./fixtures";
import { DESTINATIONS, destinationOf, type AppView } from "../web/src/lib/views";

const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

/**
 * Phase B (2026-10-24 e2e repair): the rail shows the EIGHT destinations, not a
 * flat list of every view. A single-view destination (home, chat, connections,
 * settings) is `view-<id>`; a grouped one (work, inbox, knowledge, activity) is
 * `nav-dest-<id>` and expands to its nested `view-<id>` links and `<id>-button`
 * overlays only when it holds the current view. navigation.spec.ts is the full
 * Phase-B navigation model (destinations, all 24 deep links, Alt shortcuts,
 * dialog focus); the grouped-navigation tests below keep only what it does NOT
 * cover — desktop/phone LAYOUT integrity and the collapse/drawer mechanics.
 */
const DEST_RAIL = DESTINATIONS.map((d) => (d.views.length === 1 ? `view-${d.views[0]}` : `nav-dest-${d.id}`));
const DEST_LABELS = ["Home", "Chat", "Work", "Inbox", "Knowledge", "Activity", "Connections", "Settings"];

/**
 * The nested view/overlay test-ids shown when `view`'s destination is expanded
 * (none for a single-view one). Panels is only offered when a plugin exists
 * (none in a fresh e2e home) unless it is the current view, matching NavRail.
 */
function expandedNestedIds(view: AppView): string[] {
  const dest = destinationOf(view);
  if (dest.views.length <= 1 && dest.overlays.length === 0) return [];
  // Site Decoder and Desktop apps are offered only where they can run (their
  // program is installed; Windows), so they are checked only as the open view.
  const optional: AppView[] = ["panels", "slacker", "desktop-apps"];
  const views = dest.views.filter((v) => !optional.includes(v) || view === v);
  return [...views.map((v) => `view-${v}`), ...dest.overlays.map((o) => `${o}-button`)];
}

function patchConfig(server: ServerHandle, patch: Record<string, unknown>): void {
  const file = path.join(server.home, "config.json");
  const cur = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  fs.writeFileSync(file, JSON.stringify({ ...cur, ...patch }));
}

/** A vault inside the workspace root holding a copy of the fixture daily note. */
async function withVault(server: ServerHandle): Promise<string> {
  const vault = path.join(server.root, "vault");
  fs.mkdirSync(vault, { recursive: true });
  fs.copyFileSync(path.join(fixturesDir, "vault", "2026-10-09.md"), path.join(vault, "2026-10-09.md"));
  patchConfig(server, { timezone: "UTC", vault: { root: vault } });
  await server.restart();
  return vault;
}

/** Every listed control is fully inside the viewport (x and y), with no scrolling needed. */
async function expectAllOnScreen(page: Page, ids: readonly string[], where: string): Promise<void> {
  const vp = page.viewportSize()!;
  for (const id of ids) {
    const box = await page.getByTestId(id).boundingBox();
    expect(box, `${where}: ${id}`).not.toBeNull();
    expect(box!.x, `${where}: ${id} left`).toBeGreaterThanOrEqual(0);
    expect(box!.y, `${where}: ${id} top`).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width, `${where}: ${id} right`).toBeLessThanOrEqual(vp.width);
    expect(box!.y + box!.height, `${where}: ${id} bottom`).toBeLessThanOrEqual(vp.height);
  }
}

test.describe("#16 digest templates", () => {
  test("the Templates card lists the five digests; Create makes a DISABLED job in the list", async ({ page, server }) => {
    await page.goto(appUrl(server, "intro=skip&view=home"));
    await openOverlay(page, "automations");
    const section = page.getByTestId("templates-section");
    await expect(section).toBeVisible();
    for (const id of ["daily-overview", "session-index", "email-draft", "slack-digest", "task-grooming"]) {
      await expect(page.getByTestId(`template-${id}`)).toBeVisible();
    }
    await expect(section).toContainText("disabled");
    await page.getByTestId("template-create-daily-overview").click();
    await expect(page.getByTestId("template-created-daily-overview")).toBeVisible();
    const row = page.getByTestId("job-row").filter({ hasText: "Daily overview" });
    await expect(row).toHaveAttribute("data-enabled", "false");
    await expect(row.getByTestId("job-digest-chip")).toBeVisible();
    await expect(row.getByTestId("job-enable-toggle")).not.toBeChecked();
  });
});

test.describe("#27 catalogue", () => {
  test("the Lessons → Catalogue tab lists skills and steering; Read shows plain text; Copy copies it", async ({ page, server, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto(appUrl(server, "intro=skip&view=home"));
    await openOverlay(page, "lessons");
    await page.getByTestId("tab-catalogue").click();
    await expect(page.getByTestId("catalogue-section")).toBeVisible();
    await expect(page.getByTestId("catalogue-git-safety")).toHaveAttribute("data-verified", "true");
    await expect(page.getByTestId("catalogue-code-review")).toBeVisible();
    await page.getByTestId("catalogue-read-git-safety").click();
    const text = page.getByTestId("catalogue-text-git-safety");
    await expect(text).toContainText("# Git safety");
    // Plain text: the markdown heading is NOT rendered as a heading.
    expect(await text.evaluate((el) => el.tagName)).toBe("PRE");
    await expect(text.locator("h1, h2, img, a")).toHaveCount(0);
    await page.getByTestId("catalogue-copy-git-safety").click();
    await expect(page.getByTestId("catalogue-copy-git-safety")).toHaveText("Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("# Git safety");
  });
});

test.describe("#26 quick note + daily split", () => {
  test("Capture appends under ## Quick Capture in today's note; Split writes one file per section", async ({ page, server }) => {
    const vault = await withVault(server);
    await page.clock.setFixedTime(new Date("2026-10-09T10:15:00Z"));
    await page.goto(appUrl(server, "intro=skip&view=home"));
    await expect(page.getByTestId("quick-note")).toBeVisible();
    // The browser refuses an empty capture with a reason.
    await page.getByTestId("quick-note-save").click();
    await expect(page.getByTestId("quick-note-msg")).toContainText(/type something/i);
    await page.getByTestId("quick-note-input").fill("call the venue about Friday");
    await page.getByTestId("quick-note-save").click();
    await expect(page.getByTestId("quick-note-msg")).toContainText("Quick Capture");
    await expect(page.getByTestId("quick-note-input")).toHaveValue("");
    const md = fs.readFileSync(path.join(vault, "2026-10-09.md"), "utf8");
    expect(md).toMatch(/\n## Quick Capture\n\n- \d\d:\d\d — call the venue about Friday\n$/);
    await page.getByTestId("quick-note-split").click();
    await expect(page.getByTestId("quick-note-msg")).toContainText("Split into 5 file(s)");
    await expect(page.getByTestId("quick-note-split-list")).toContainText("2026-10-09/quick-capture.md");
    expect(fs.readFileSync(path.join(vault, "2026-10-09", "agenda.md"), "utf8")).toContain("- 09:00 — Team stand-up");
  });
});

test.describe("#30 Matrix theme", () => {
  test("rain behind black panels, neutral body text, green only on accents; static under reduced motion", async ({ page, server }) => {
    await page.addInitScript(() => window.localStorage.setItem("vault-studio.theme", "matrix"));
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(appUrl(server, "intro=skip&view=home"));
    await expect(page.locator("html")).toHaveAttribute("data-theme", "matrix");
    const rain = page.getByTestId("matrix-rain");
    await expect(rain).toHaveAttribute("aria-hidden", "true");
    await expect(rain).toHaveAttribute("data-animated", "true");
    const style = await rain.evaluate((el) => {
      const s = getComputedStyle(el);
      return { z: s.zIndex, pe: s.pointerEvents, position: s.position, opacity: Number(s.opacity) };
    });
    expect(style).toMatchObject({ z: "-1", pe: "none", position: "fixed" });
    expect(style.opacity).toBeLessThanOrEqual(0.5);
    // Body text is neutral grey; panels are near-black; the accent is green.
    const colours = await page.evaluate(() => {
      const card = document.querySelector(".vs-card");
      const btn = document.querySelector(".vs-btn:not(.vs-btn-ghost)");
      return {
        text: getComputedStyle(document.body).color,
        card: card ? getComputedStyle(card).backgroundColor : "",
        topbar: getComputedStyle(document.querySelector(".vs-topbar")!).backgroundColor,
        button: btn ? getComputedStyle(btn).backgroundColor : "",
      };
    });
    expect(colours.text).toBe("rgb(226, 230, 227)");
    expect(colours.card).toBe("rgb(5, 8, 6)");
    expect(colours.topbar).toBe("rgb(5, 8, 6)");
    expect(colours.button).toBe("rgb(61, 220, 104)");
    // A click on a panel reaches the panel, never the canvas.
    const box = await page.getByTestId("home-greeting").boundingBox();
    const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, { x: box!.x + 4, y: box!.y + 4 });
    expect(hit).not.toBe("CANVAS");
    // Reduced motion, switched live: one still frame, no animation.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(rain).toHaveAttribute("data-animated", "false");
    await page.reload();
    await expect(page.getByTestId("matrix-rain")).toHaveAttribute("data-animated", "false");
    // Another theme removes the canvas.
    await page.getByTestId("theme-toggle").click();
    await expect(page.getByTestId("matrix-rain")).toHaveCount(0);
  });
});

for (const vp of [
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
]) {
  test.describe(`grouped navigation at ${vp.width} px`, () => {
    test.use({ viewport: vp });

    test("every destination and the active group are on screen; the top bar is one row; nothing is clipped", async ({ page, server }) => {
      // Voice commands turned on: the menu then holds every page (its entry is left out while it is off).
      await voiceCommandsOn(page);
      for (const view of ["chat", "home", "pipeline"] as const) {
        await page.goto(appUrl(server, `intro=skip&view=${view}`));
        await expect(page.getByTestId(`view-${view}`)).toHaveAttribute("aria-current", "page");
        await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
        // The top-bar controls and the collapse toggle fit on screen (they sit
        // outside the scrolling rail body, so they are always in the viewport).
        await expectAllOnScreen(page, ["nav-collapse", "theme-toggle", "palette-button", ...(view === "chat" ? ["layout-1", "layout-2", "layout-4"] : [])], `${vp.width} ${view}`);
        // Every destination is on the rail; the active group's nested views and
        // overlay are present. The rail scrolls vertically by design (NavRail:
        // "scales to more views by scrolling instead of wrapping"), so we assert
        // presence, not that each sits inside the vertical viewport.
        for (const id of [...DEST_RAIL, ...expandedNestedIds(view)]) await expect(page.getByTestId(id)).toBeVisible();
        // Nothing is clipped SIDEWAYS, no label is cut off, and the top bar is one row.
        const overflow = await page.evaluate(() => ({
          sideways: [...document.querySelectorAll(".vs-topbar, [data-testid=view-switch], [data-testid=nav-rail]")].filter((el) => el.scrollWidth > el.clientWidth + 1).length,
          doc: document.documentElement.scrollWidth - window.innerWidth,
          topbar: document.querySelector(".vs-topbar")!.getBoundingClientRect().height,
          // No top-level destination label is clipped. Indented nested sub-items
          // carry a shortcut badge and may ellipsis-truncate the longest label
          // by design (the full name stays as the accessible name), so they are
          // excluded here; horizontal overflow is still caught by sideways/doc.
          cut: [...document.querySelectorAll(".vs-nav-item:not(.vs-nav-subitem) .vs-nav-text")].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent),
        }));
        expect(overflow, `${vp.width} ${view}`).toEqual({ sideways: 0, doc: 0, topbar: overflow.topbar, cut: [] });
        expect(overflow.topbar, `${vp.width} ${view}: one row`).toBeLessThan(56);
      }
      // Phase B: one labelled list of the eight destinations in order (the old
      // Overview/Workspace/System groups and the Settings dialog button are
      // gone — Settings is a page; navigation.spec.ts covers the full model).
      const names = await page.getByRole("list", { name: "Destinations" }).locator(":scope > li > a").allTextContents();
      expect(names.map((n) => n.replace(/(⌥|Alt\+)\d/, "").trim())).toEqual(DEST_LABELS);
    });

    test("deep links, the address bar, Alt shortcuts and the collapsed rail", async ({ page, server }) => {
      await page.goto(appUrl(server, "intro=skip&view=health"));
      await expect(page.getByTestId("health-view")).toBeVisible();
      await expect(page.getByTestId("view-health")).toHaveAttribute("aria-current", "page");
      // Health is a nested Work view, so its destination is marked active.
      await expect(page.getByTestId("nav-dest-work")).toHaveAttribute("aria-current", "true");
      // A view is a real link to ?view=<id> (so open-in-new-tab / copy-link deep links).
      expect(await page.getByTestId("view-health").getAttribute("href")).toMatch(/[?&]view=health(&|$)/);
      // Open a nested view through its destination; the address bar follows and survives a reload.
      await page.getByTestId("nav-dest-knowledge").click();
      await page.getByTestId("view-memory").click();
      await expect(page.getByTestId("memory-view")).toBeVisible();
      expect(new URL(page.url()).searchParams.get("view")).toBe("memory");
      expect(new URL(page.url()).searchParams.get("intro")).toBe("skip");
      await page.reload();
      await expect(page.getByTestId("memory-view")).toBeVisible();
      // Alt shortcuts are unchanged (APP_VIEWS order); Command Centre is under Work.
      await page.keyboard.press("Alt+3");
      await expect(page.getByTestId("command-centre-view")).toBeVisible();
      await expect(page.getByTestId("view-command-centre")).toHaveAttribute("aria-current", "page");
      expect(await page.getByTestId("view-command-centre").getAttribute("title")).toBe("Command Centre (Alt+3)");
      // Collapse: narrower rail, item accessible names kept, remembered across a reload.
      const rail = page.getByTestId("nav-rail");
      const wide = (await rail.boundingBox())!.width;
      await page.getByTestId("nav-collapse").click();
      await expect(page.getByTestId("nav-collapse")).toHaveAttribute("aria-expanded", "false");
      expect((await rail.boundingBox())!.width).toBeLessThan(wide / 2);
      await expect(page.getByRole("link", { name: "Command Centre" })).toBeVisible();
      await page.reload();
      await expect(page.getByTestId("nav-rail")).toHaveAttribute("data-collapsed", "true");
      // Expand again. (Phase B has no settings-button/settings-close on the rail:
      // Settings is a destination page, covered by navigation.spec.ts.)
      await page.getByTestId("nav-collapse").click();
      await expect(page.getByTestId("nav-rail")).toHaveAttribute("data-collapsed", "false");
    });
  });
}

test.describe("grouped navigation at 390 px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("one-row top bar; the drawer holds every destination (and an expanded group) in bounds; the two drawers never stack", async ({ page, server }) => {
    // Voice commands turned on: the drawer then holds every page (its entry is left out while it is off).
    await voiceCommandsOn(page);
    await page.goto(appUrl(server, "intro=skip&view=chat"));
    await expect(page.getByTestId("sidebar-toggle")).toBeVisible();
    const topbarH = await page.evaluate(() => document.querySelector(".vs-topbar")!.getBoundingClientRect().height);
    // Menu, sessions, brand, theme, palette on one row (same vertical centre); the layout picker may wrap below.
    const centres = await page.evaluate(() =>
      ["nav-toggle", "sidebar-toggle", "theme-toggle", "palette-button"].map((id) => {
        const r = document.querySelector(`[data-testid=${id}]`)!.getBoundingClientRect();
        return r.top + r.height / 2;
      }),
    );
    expect(Math.max(...centres) - Math.min(...centres), `centres ${centres.join(",")}`).toBeLessThanOrEqual(4);
    expect(topbarH).toBeLessThan(110);
    await page.getByTestId("sidebar-toggle").click();
    await expect(page.getByTestId("sidebar")).toHaveAttribute("role", "dialog");
    // The nav drawer is inert while the sessions drawer is open...
    expect(await page.evaluate(() => document.querySelector("[data-testid=nav-rail]")!.closest("[inert]") !== null)).toBe(true);
    await page.keyboard.press("Escape");
    // ...and opening the nav drawer closes the sessions drawer.
    await page.getByTestId("nav-toggle").click();
    await expect(page.getByTestId("nav-rail")).toHaveAttribute("role", "dialog");
    await expect(page.getByTestId("sidebar")).not.toHaveAttribute("role", "dialog");
    const vp = page.viewportSize()!;
    const inBounds = async (id: string) => {
      await page.getByTestId(id).scrollIntoViewIfNeeded();
      const box = (await page.getByTestId(id).boundingBox())!;
      expect(box.x, id).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, id).toBeLessThanOrEqual(vp.width);
      expect(box.height, `${id} touch target`).toBeGreaterThanOrEqual(32);
    };
    // Phase B: the drawer holds the eight destinations, each in bounds with a real touch target.
    for (const id of DEST_RAIL) await inBounds(id);
    // Opening a grouped destination expands its nested views and overlay in the
    // drawer (the destination click navigates and closes the drawer, so reopen).
    await page.getByTestId("nav-dest-work").click();
    await page.getByTestId("nav-toggle").click();
    await expect(page.getByTestId("nav-rail")).toHaveAttribute("role", "dialog");
    for (const id of expandedNestedIds("command-centre")) await inBounds(id);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    // The desktop-only collapse control is not offered in the drawer.
    await expect(page.getByTestId("nav-collapse")).toBeHidden();
  });

  test("review m4: Alt+digit with the drawer open closes it, then switches view (focus back on Menu)", async ({ page, server }) => {
    await page.goto(appUrl(server, "intro=skip&view=home"));
    await page.getByTestId("nav-toggle").click();
    await expect(page.getByTestId("nav-rail")).toHaveAttribute("role", "dialog");
    await page.keyboard.press("Alt+3");
    await expect(page.getByTestId("command-centre-view")).toBeVisible();
    await expect(page.getByTestId("view-switch")).toBeHidden();
    await expect(page.getByTestId("nav-rail")).not.toHaveAttribute("role", "dialog");
    await expect(page.getByTestId("nav-toggle")).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe("nav-toggle");
    expect(await page.evaluate(() => document.querySelector("[data-testid=command-centre-view]")!.closest("[inert]") !== null)).toBe(false);
  });
});

test.describe("review NIT: Home's section numbers follow the page order", () => {
  for (const vp of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    // A fresh e2e home installs no plugins (navigation.spec.ts relies on the
    // same baseline: no panel plugin, so no Panels tool), and no builtin plugin
    // is auto-registered. So Home shows only its data-backed sections — Today's
    // note (01), Quick capture (02, vault set) and Today's inbox (03). With no
    // brief run and no plugin panels, those become links on the "Set up" line
    // and their sections are left out; the numbers stay consecutive in reading
    // order — the NIT this test guards. (The Apps and Panels sections need an
    // installed plugin, so they are not exercised here; a seeded-plugin Home
    // is out of scope for this e2e-repair of the navigation shell.)
    test(`numbers run consecutively in reading order at ${vp.width} px`, async ({ page, server }) => {
      await withVault(server);
      await page.setViewportSize(vp);
      await page.goto(appUrl(server, "intro=skip&view=home"));
      await expect(page.getByTestId("quick-note")).toBeVisible();
      // Wait for every async source to settle: with no brief and no plugin
      // panels, both resolve to "Set up" links, which fixes the section count.
      await expect(page.getByTestId("home-setup-brief")).toBeVisible();
      await expect(page.getByTestId("home-setup-panels")).toBeVisible();
      const heads = await page.evaluate(() =>
        [...document.querySelectorAll(".vs-home-head")].map((h) => {
          const r = h.getBoundingClientRect();
          return { n: h.querySelector(".vs-eyebrow")?.textContent ?? "", title: h.querySelector("h3")?.textContent ?? "", x: Math.round(r.left), y: Math.round(r.top) };
        }),
      );
      expect(heads.map((h) => h.n)).toEqual(["01", "02", "03"]);
      expect(heads.map((h) => h.title)).toEqual(["Today's note", "Quick capture", "Today's inbox"]);
      // Reading order: column by column (left column first), top to bottom.
      const sorted = [...heads].sort((a, b) => a.x - b.x || a.y - b.y);
      expect(sorted.map((h) => h.n)).toEqual(["01", "02", "03"]);
    });
  }
});
