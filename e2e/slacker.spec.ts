/**
 * e2e/slacker.spec.ts — edition 3 (package A) in the browser, with the
 * OFFLINE fake CLI (server/__fixtures__/fake-slacker.mjs) as the Slacker
 * command: nothing reaches the network.
 *
 * Unconfigured, the tab says "Not configured" and links to Settings. Set
 * up, "Build from site" runs the fake, the four stages complete in order,
 * the Impact tab shows the run's own impact text, the APIs tab lists the
 * calls from the log and recipe, and the programmatic recipe exports and is
 * added to Settings > MCP switched off.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, appUrl, openSettings, openSettingsTab, type ServerHandle } from "./fixtures";

const FAKE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "server", "__fixtures__", "fake-slacker.mjs");

async function configure(server: ServerHandle, env: Record<string, string> = {}): Promise<void> {
  const bin = path.join(server.root, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const exe = path.join(bin, "slacker");
  fs.copyFileSync(FAKE, exe);
  fs.chmodSync(exe, 0o755);
  const res = await fetch(`${server.baseURL}/api/slacker/settings`, {
    method: "PUT",
    headers: { "x-vault-token": server.token, "content-type": "application/json" },
    body: JSON.stringify({ enabled: true, command: exe, home: path.join(server.root, "slacker-state"), model: "fake-model", env }),
  });
  expect(res.status).toBe(200);
}

/**
 * Answer GET /api/slacker/status as a machine with (or without) the Site
 * Decoder program would, whatever this machine has installed. Only `detected`
 * and `installed` are changed; the rest is the server's own answer.
 */
async function pretendProgram(page: import("@playwright/test").Page, found: boolean): Promise<void> {
  await page.route("**/api/slacker/status", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as Record<string, unknown>;
    await route.fulfill({ response: res, json: { ...body, detected: found, installed: found } });
  });
}

/** Start this page in Simple view (the shared fixture starts every page in "Show all tools"). */
async function simpleView(page: import("@playwright/test").Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("vault-studio.show-all-tools", "0"));
}

/** The menu's top-level entries, without their Alt shortcut text. */
async function railNames(page: import("@playwright/test").Page): Promise<string[]> {
  const names = await page.getByRole("list", { name: "Destinations" }).locator(":scope > li > a").allTextContents();
  return names.map((n) => n.replace(/(⌥|Alt\+)\d/, "").trim());
}

test("Simple view, program missing: the direct link is a seventh entry on a one-line page, and the palette does not offer it", async ({ page, server }) => {
  await simpleView(page);
  await pretendProgram(page, false);
  await page.goto(appUrl(server, "intro=skip&view=slacker"));
  const missing = page.getByTestId("tool-missing");
  await expect(missing.getByRole("heading", { level: 2 })).toHaveText("Site Decoder");
  await expect(missing.locator("p")).toHaveText("This tool needs a program that is not installed.");
  // One line and two buttons: none of the page's own controls.
  await expect(missing.getByRole("button")).toHaveText(["Go to Home", "Set its location"]);
  await expect(page.getByTestId("slacker-build")).toHaveCount(0);
  // The six, plus the open page as a marked seventh entry.
  expect(await railNames(page)).toEqual(["Home", "Chat", "Projects", "Vault Brain", "Connections", "Settings", "Site DecoderNot in menu"]);
  await expect(page.getByTestId("view-slacker")).toHaveAttribute("aria-current", "page");
  // The palette leaves it out; Lessons (a dialog with no link) is offered there.
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("Site Decoder");
  await expect(page.getByTestId("palette-cmd-view-slacker")).toHaveCount(0);
  await page.getByTestId("palette-input").fill("lessons");
  await page.getByTestId("palette-cmd-lessons").click();
  await expect(page.getByTestId("lessons-page")).toBeVisible();
});

test("program missing: Set its location opens the Site Decoder settings, and a saved path brings the page and its menu entry without a reload", async ({ page, server }) => {
  // Auto-detect finds nothing, whatever this machine has; `installed` is the
  // server's own answer, so it turns true once a command that resolves is saved.
  await page.route("**/api/slacker/status", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as Record<string, unknown>;
    await route.fulfill({ response: res, json: { ...body, detected: false } });
  });
  const bin = path.join(server.root, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const exe = path.join(bin, "slacker");
  fs.copyFileSync(FAKE, exe);
  fs.chmodSync(exe, 0o755);

  await page.goto(appUrl(server, "intro=skip&view=slacker"));
  await expect(page.getByTestId("tool-missing")).toBeVisible();
  await page.getByTestId("tool-missing-locate").click();
  // The section the menu and the board hide is on screen, ready for the path.
  const section = page.getByTestId("slacker-settings");
  await expect(section).toBeVisible();
  await expect(section.getByRole("heading", { level: 3 })).toHaveText("Site Decoder");
  await page.getByTestId("slacker-enabled").check();
  await page.getByTestId("slacker-command").fill(exe);
  await page.getByTestId("slacker-home").fill(path.join(server.root, "slacker-state"));
  await page.getByTestId("slacker-model").fill("fake-model");
  await page.getByTestId("slacker-save").click();
  await expect(page.getByTestId("slacker-settings-msg")).toHaveText("Saved.");
  // No reload: the facts were read again, so the real page replaced the one-line page...
  await expect(page.getByTestId("tool-missing")).toHaveCount(0);
  await page.getByTestId("settings-close").click();
  await expect(page.getByTestId("slacker-status")).toHaveText("Ready");
  // ...and Work lists Site Decoder now.
  await expect(page.getByTestId("view-slacker")).toBeVisible();
});

test("a failed check is retried, and is not shown as not installed", async ({ page, server }) => {
  let calls = 0;
  await page.route("**/api/slacker/status", async (route) => {
    calls += 1;
    // The first two reads (the read and its one retry) fail; later reads answer.
    if (calls <= 2) return route.abort();
    const res = await route.fetch();
    const body = (await res.json()) as Record<string, unknown>;
    await route.fulfill({ response: res, json: { ...body, detected: true, installed: true } });
  });
  await page.goto(appUrl(server, "intro=skip&view=slacker"));
  await expect(page.getByTestId("tool-check-failed")).toContainText("Vault Studio could not check for this tool.");
  await expect(page.getByTestId("tool-missing")).toHaveCount(0);
  await page.getByTestId("tool-check-retry").click();
  await expect(page.getByTestId("slacker-status")).toBeVisible();
});

test("without the program: no menu entry, no Settings section, and a direct link shows one line and Go to Home", async ({ page, server }) => {
  await pretendProgram(page, false);
  await page.goto(appUrl(server, "intro=skip&view=slacker"));
  await expect(page.getByTestId("tool-missing")).toContainText("This tool needs a program that is not installed.");
  await expect(page.getByTestId("slacker-build")).toHaveCount(0);
  await page.getByTestId("tool-missing-back").click();
  await expect(page.getByTestId("home-view")).toBeVisible();
  // All tools: Work lists its pages, and Site Decoder is not one of them.
  await page.getByTestId("nav-dest-work").click();
  await expect(page.getByTestId("view-builds")).toBeVisible();
  await expect(page.getByTestId("view-slacker")).toHaveCount(0);
  await openSettings(page);
  await openSettingsTab(page, "tools", true);
  await expect(page.getByTestId("tool-tile-skills")).toBeVisible();
  await expect(page.getByTestId("tool-tile-slacker")).toHaveCount(0);
  await expect(page.getByTestId("slacker-settings")).toHaveCount(0);
});

test("with the program found but not set up, the Site Decoder tab says so and points at Settings", async ({ page, server }) => {
  await pretendProgram(page, true);
  await page.goto(appUrl(server, "intro=skip&view=slacker"));
  await expect(page.getByRole("heading", { level: 2, name: "Site Decoder" })).toBeVisible();
  await expect(page.getByTestId("slacker-status")).toHaveText("Not configured");
  // The not-ready notice is now a setup checklist with a Finish setup button.
  await expect(page.getByTestId("slacker-not-ready")).toContainText("Point Studio at the Site Decoder program");
  await expect(page.getByTestId("slacker-build")).toBeDisabled();
  await page.getByTestId("slacker-setup-open").click();
  // Phase B: openSettingsAt now lands on the Settings PAGE scrolled to the Site
  // Decoder section (the legacy settings dialog / .vs-settings-card is gone).
  await expect(page.getByTestId("settings-page")).toBeVisible();
  await expect(page.getByTestId("slacker-settings")).toBeVisible();
  await expect(page.getByTestId("slacker-settings").getByRole("heading", { level: 3 })).toHaveText("Site Decoder");
});

test("Build from site runs the fake CLI through four stages and shows Impact, APIs and an exportable recipe", async ({ page, server }) => {
  await configure(server, { FAKE_SLACKER_DELAY_MS: "250" });
  await page.goto(appUrl(server, "intro=skip&view=slacker"));
  await expect(page.getByTestId("slacker-status")).toHaveText("Ready");
  // Review m7: cookie import is off by default and says what it really imports.
  await expect(page.getByTestId("slacker-cookies")).not.toBeChecked();
  await expect(page.getByTestId("slacker-cookies-note")).toHaveText("Imports every cookie from your Firefox profile, for all sites, into this run.");

  await page.getByTestId("slacker-site").fill("https://example.test/reports");
  await page.getByTestId("slacker-goal").fill("read the capacity table for today");
  await expect(page.getByTestId("slacker-name")).toHaveAttribute("placeholder", "example_read_the_capacity_table");
  await page.getByTestId("slacker-build").click();

  for (const s of ["orient", "capture", "prove", "freeze"]) {
    await expect(page.getByTestId(`slacker-stage-${s}`)).toHaveAttribute("data-state", "done", { timeout: 15_000 });
  }
  await expect(page.getByTestId("slacker-end")).toHaveText("Finished.");
  await expect(page.getByTestId("slacker-log")).toContainText("## CAPTURE");

  await expect(page.getByTestId("slacker-impact")).toContainText("writes nothing");
  await page.getByTestId("slacker-tab-apis").click();
  await expect(page.getByTestId("slacker-api-row").first()).toContainText("https://example.test/");
  await page.getByTestId("slacker-tab-recipe").click();
  await expect(page.getByTestId("slacker-recipe-type")).toHaveText("programmatic");

  await page.getByTestId("slacker-results").getByTestId("slacker-export-btn").click();
  await page.getByTestId("slacker-results").getByTestId("slacker-add-mcp").click();
  await expect(page.getByTestId("slacker-results").getByTestId("slacker-added")).toContainText("off until you turn it on");

  await expect(page.locator('[data-testid="slacker-recipe"][data-name="example_read_the_capacity_table"]')).toBeVisible();
  await expect(page.getByTestId("slacker-history-run")).toHaveCount(1);
});
