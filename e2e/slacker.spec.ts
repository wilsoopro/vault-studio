/**
 * e2e/slacker.spec.ts — edition 3 (package A) in the browser, with the
 * OFFLINE fake CLI (server/__fixtures__/fake-slacker.mjs) as the Slacker
 * command: nothing reaches the network.
 *
 * Not set up, the page says "Not set up yet" and its one button opens the
 * guided setup in Settings: three rows (where is the program, which AI,
 * turn it on) that a new user finishes by clicking, with a tick or one red
 * line each. Set up, "Start decoding" runs the fake, the four stages
 * complete in order, the Report tab shows the run's own report, the Data
 * tab lists the calls from the log and saved steps, and steps that run by
 * themselves are saved as an app and added to Settings > Apps switched off.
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
  // The typed route: each closed fold holds one box and saves on Use this.
  await page.getByTestId("slacker-advanced").locator("summary").click();
  await page.getByTestId("slacker-home").fill(path.join(server.root, "slacker-state"));
  await page.getByTestId("slacker-advanced-save").click();
  await expect(page.getByTestId("slacker-settings-msg")).toHaveText("Saved.");
  await page.getByTestId("slacker-command-fold").locator("summary").click();
  await page.getByTestId("slacker-command").fill(exe);
  await page.getByTestId("slacker-command-use").click();
  await expect(page.getByTestId("slacker-row-program-line")).toHaveText("Found on this computer.");
  await page.getByTestId("slacker-model-fold").locator("summary").click();
  await page.getByTestId("slacker-model").fill("fake-model");
  await page.getByTestId("slacker-model-use").click();
  await expect(page.getByTestId("slacker-row-ai-line")).toHaveText("Chosen.");
  await page.getByTestId("slacker-check").click();
  await expect(page.getByTestId("slacker-row-check-line")).toHaveText("Ready. Open Site Decoder.");
  // No reload: the facts were read again, so the real page replaced the one-line page...
  await expect(page.getByTestId("tool-missing")).toHaveCount(0);
  await page.getByTestId("slacker-open-page").click();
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
  await expect(page.getByTestId("slacker-status")).toHaveText("Not set up yet");
  // The not-ready notice asks the same three questions as Settings, with one button.
  const notReady = page.getByTestId("slacker-not-ready");
  await expect(notReady.locator("li")).toHaveText([/Where is the program\?/, /Which AI should it use\?/, /Turn it on/]);
  await expect(notReady.getByRole("button")).toHaveText(["Finish setup"]);
  await expect(page.getByTestId("slacker-build")).toBeDisabled();
  await page.getByTestId("slacker-setup-open").click();
  // Phase B: openSettingsAt now lands on the Settings PAGE scrolled to the Site
  // Decoder section (the legacy settings dialog / .vs-settings-card is gone).
  await expect(page.getByTestId("settings-page")).toBeVisible();
  await expect(page.getByTestId("slacker-settings")).toBeVisible();
  await expect(page.getByTestId("slacker-settings").getByRole("heading", { level: 3 })).toHaveText("Site Decoder");
});

/** Put a file at <root>/<rel> that the system will start as a program. */
function installProgram(server: ServerHandle, rel: string, source: string | { copyOf: string }): string {
  const file = path.join(server.root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (typeof source === "string") fs.writeFileSync(file, source);
  else fs.copyFileSync(source.copyOf, file);
  fs.chmodSync(file, 0o755);
  return file;
}

/**
 * A computer where setup has not started: the program is not where programs
 * are normally found (so Find it for me finds nothing, whatever this machine
 * has), and the user has one AWS Bedrock service with one model. Site
 * Decoder's own files go under the test's folder, not the real home.
 */
async function asNewUser(page: import("@playwright/test").Page, server: ServerHandle): Promise<void> {
  const res = await fetch(`${server.baseURL}/api/slacker/settings`, {
    method: "PUT",
    headers: { "x-vault-token": server.token, "content-type": "application/json" },
    body: JSON.stringify({ home: path.join(server.root, "slacker-state") }),
  });
  expect(res.status).toBe(200);
  await page.route("**/api/slacker/status", async (route) => {
    const real = await route.fetch();
    await route.fulfill({ response: real, json: { ...((await real.json()) as Record<string, unknown>), detected: true } });
  });
  await page.route("**/api/slacker/settings", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const real = await route.fetch();
    const body = (await real.json()) as { presets: { id: string }[] };
    await route.fulfill({ response: real, json: { ...body, presets: body.presets.filter((p) => p.id !== "detected") } });
  });
  await page.route("**/api/config", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const real = await route.fetch();
    const body = (await real.json()) as { providers: Record<string, unknown> };
    await route.fulfill({ response: real, json: { ...body, providers: { ...body.providers, bedrock: { type: "bedrock", hasApiKey: false } } } });
  });
  await page.route(/\/api\/models\?provider=bedrock/, (route) =>
    route.fulfill({ json: { models: [{ id: "anthropic.claude-3-haiku-20240307-v1:0", label: "Claude 3 Haiku" }], status: "live" } }),
  );
}

/** Open the guided setup from the page's one button. */
async function openSetup(page: import("@playwright/test").Page, server: ServerHandle) {
  await page.goto(appUrl(server, "intro=skip&view=slacker"));
  await page.getByTestId("slacker-setup-open").click();
  const section = page.getByTestId("slacker-settings");
  await expect(section.getByTestId("slacker-row-program")).toBeVisible();
  return section;
}

/** Choose a file under the test's folder (the first allowed folder) in the picker. */
async function chooseFile(page: import("@playwright/test").Page, folders: string[], name: string): Promise<void> {
  await page.getByTestId("slacker-choose").click();
  await page.getByTestId("file-picker-place-1").click();
  for (const f of folders) await page.getByTestId(`file-picker-dir-${f}`).click();
  await page.getByTestId(`file-picker-file-${name}`).click();
  await expect(page.getByTestId("file-picker")).toHaveCount(0);
}

const noSideScroll = (page: import("@playwright/test").Page): Promise<boolean> =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test("a new user answers the three rows by clicking and sees the tick", async ({ page, server }) => {
  installProgram(server, "bin/slacker", { copyOf: FAKE });
  await asNewUser(page, server);
  const section = await openSetup(page, server);

  // The first view: three questions to do, nothing red, and none of the words a non-coder does not know.
  // Which AI is answered from the start: the program chooses until the user picks one.
  await expect(section.locator('.vs-sd-row[data-state="todo"]')).toHaveCount(2);
  await expect(page.getByTestId("slacker-row-ai-line")).toHaveText("The program will choose.");
  await expect(page.getByTestId("slacker-ai-select")).toHaveValue("");
  await expect(section.getByRole("alert")).toHaveCount(0);
  expect(await section.innerText()).not.toMatch(/\bCLI\b|shell|environment|secrets\.json|-m\b|recipes\/|\bpath\b/i);
  await expect(page.getByTestId("slacker-check")).toBeDisabled();
  await expect(page.getByTestId("slacker-save")).toHaveCount(0);

  // 1. Where is the program?
  await page.getByTestId("slacker-find").click();
  await expect(page.getByTestId("slacker-row-program-line")).toHaveText("Not found. Press Choose the file.");
  await chooseFile(page, ["bin"], "slacker");
  await expect(page.getByTestId("slacker-row-program-line")).toHaveText("Found on this computer.");

  // 2. Which AI should it use? The user's own model, by its friendly name.
  await page.getByTestId("slacker-ai-select").selectOption({ label: "Claude 3 Haiku" });
  await expect(page.getByTestId("slacker-row-ai-line")).toHaveText("Chosen.");

  // 3. Turn it on.
  await page.getByTestId("slacker-check").click();
  await expect(page.getByTestId("slacker-row-check-line")).toHaveText("Ready. Open Site Decoder.");
  await expect(page.getByTestId("slacker-row-check-note")).toHaveText("Version 1.2.3");
  await expect(section.locator('.vs-sd-row[data-state="done"]')).toHaveCount(3);
  await expect(section.getByRole("alert")).toHaveCount(0);

  await page.getByTestId("slacker-open-page").click();
  await expect(page.getByTestId("slacker-status")).toHaveText("Ready");
  await expect(page.getByTestId("slacker-not-ready")).toHaveCount(0);
});

test("the AI question can be left alone: the check passes with the program's own choice", async ({ page, server }) => {
  installProgram(server, "bin/slacker", { copyOf: FAKE });
  await asNewUser(page, server);
  const section = await openSetup(page, server);

  await chooseFile(page, ["bin"], "slacker");
  await expect(page.getByTestId("slacker-row-ai")).toHaveAttribute("data-state", "done");
  await page.getByTestId("slacker-check").click();

  await expect(page.getByTestId("slacker-row-check-line")).toHaveText("Ready. Open Site Decoder.");
  await expect(section.getByRole("alert")).toHaveCount(0);
  // Picking a model and going back saves "no model" again.
  await page.getByTestId("slacker-ai-select").selectOption({ label: "Claude 3 Haiku" });
  await expect(page.getByTestId("slacker-row-ai-line")).toHaveText("Chosen.");
  await page.getByTestId("slacker-ai-select").selectOption({ label: "Let the program choose (recommended)" });
  await expect(page.getByTestId("slacker-row-ai-line")).toHaveText("The program will choose.");
});

test("a wrong file shows one red line and one fix", async ({ page, server }) => {
  fs.writeFileSync(path.join(server.root, "notes.txt"), "not a program\n");
  // It starts and ends cleanly, but its version line names another program.
  installProgram(server, "bin/other-tool", '#!/usr/bin/env node\nconsole.log("other-tool 2.0.0 (build 12345678)");\n');
  await asNewUser(page, server);
  const section = await openSetup(page, server);

  // A file that is not a program at all: row 1 says so, and the check waits.
  await chooseFile(page, [], "notes.txt");
  await expect(page.getByTestId("slacker-row-program")).toHaveAttribute("data-state", "problem");
  await expect(section.getByRole("alert")).toHaveText(["That file cannot be used. Press Choose the file."]);
  await expect(page.getByTestId("slacker-check")).toBeDisabled();

  // A program, but not this one: it starts, so only the check can tell.
  await chooseFile(page, ["bin"], "other-tool");
  await expect(page.getByTestId("slacker-row-program-line")).toHaveText("Found on this computer.");
  await page.getByTestId("slacker-ai-select").selectOption({ label: "Claude 3 Haiku" });
  await page.getByTestId("slacker-check").click();
  await expect(page.getByTestId("slacker-row-check")).toHaveAttribute("data-state", "problem");
  await expect(section.getByRole("alert")).toHaveText(["That file is not the program. Press Choose the file and pick the program."]);
  await expect(page.getByTestId("slacker-open-page")).toHaveCount(0);
  // A failed check does not switch Site Decoder on.
  await expect(page.getByTestId("slacker-turn-off")).toHaveCount(0);
  const saved = await fetch(`${server.baseURL}/api/slacker/settings`, { headers: { "x-vault-token": server.token } });
  expect(((await saved.json()) as { enabled: boolean }).enabled).toBe(false);
});

test("changing the program while it is on switches it off until the check passes again", async ({ page, server }) => {
  installProgram(server, "bin/slacker", { copyOf: FAKE });
  const second = installProgram(server, "bin2/slacker", { copyOf: FAKE });
  await asNewUser(page, server);
  const section = await openSetup(page, server);
  const enabled = async (): Promise<boolean> => {
    const saved = await fetch(`${server.baseURL}/api/slacker/settings`, { headers: { "x-vault-token": server.token } });
    return ((await saved.json()) as { enabled: boolean }).enabled;
  };
  await chooseFile(page, ["bin"], "slacker");
  await page.getByTestId("slacker-check").click();
  await expect(page.getByTestId("slacker-row-check-line")).toHaveText("Ready. Open Site Decoder.");
  expect(await enabled()).toBe(true);

  // A different program file: the same save switches Site Decoder off.
  await page.getByTestId("slacker-command-fold").locator("summary").click();
  await page.getByTestId("slacker-command").fill(second);
  await page.getByTestId("slacker-command-use").click();

  await expect(page.getByTestId("slacker-row-check")).toHaveAttribute("data-state", "todo");
  await expect(page.getByTestId("slacker-row-check-line")).toHaveText("The program changed. Press Check it works.");
  await expect(section.getByRole("alert")).toHaveCount(0);
  await expect(page.getByTestId("slacker-open-page")).toHaveCount(0);
  await expect(page.getByTestId("slacker-turn-off")).toHaveCount(0);
  expect(await enabled()).toBe(false);

  await page.getByTestId("slacker-check").click();
  await expect(page.getByTestId("slacker-row-check-line")).toHaveText("Ready. Open Site Decoder.");
  expect(await enabled()).toBe(true);
});

test("a check request that fails says to press it again, not to install again", async ({ page, server }) => {
  installProgram(server, "bin/slacker", { copyOf: FAKE });
  await asNewUser(page, server);
  await page.route("**/api/slacker/check", (route) => route.fulfill({ status: 429, json: { error: "a check is already running" } }));
  const section = await openSetup(page, server);

  await chooseFile(page, ["bin"], "slacker");
  await page.getByTestId("slacker-check").click();

  await expect(section.getByRole("alert")).toHaveText(["Could not check. Press Check it works again."]);
  await expect(page.getByTestId("slacker-turn-off")).toHaveCount(0);
});

test("a check that passes but cannot be switched on says it did not save", async ({ page, server }) => {
  installProgram(server, "bin/slacker", { copyOf: FAKE });
  await asNewUser(page, server);
  // The switch-on save fails; every other save goes through.
  await page.route("**/api/slacker/settings", (route) => {
    const req = route.request();
    const body = req.method() === "PUT" ? (req.postDataJSON() as { enabled?: boolean } | null) : null;
    return body?.enabled === true ? route.fulfill({ status: 500, json: { error: "could not save config.json" } }) : route.fallback();
  });
  const section = await openSetup(page, server);

  await chooseFile(page, ["bin"], "slacker");
  await page.getByTestId("slacker-check").click();

  // Its own line: not a cause about the program, which did start.
  await expect(section.getByRole("alert")).toHaveText(["That did not save. Press it again."]);
  await expect(page.getByTestId("slacker-row-check")).toHaveAttribute("data-state", "problem");
  await expect(page.getByTestId("slacker-open-page")).toHaveCount(0);
});

test("at phone width the setup and the page have no sideways scroll", async ({ page, server }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  installProgram(server, "bin/slacker", { copyOf: FAKE });
  await asNewUser(page, server);
  const section = await openSetup(page, server);
  expect(await noSideScroll(page)).toBe(true);
  // Every fold open: the widest the section gets.
  for (const fold of ["slacker-how", "slacker-command-fold", "slacker-model-fold", "slacker-advanced"]) await page.getByTestId(fold).locator("summary").first().click();
  await page.getByTestId("slacker-env-add").click();
  expect(await noSideScroll(page)).toBe(true);
  expect(await section.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // The picker, then the finished rows.
  await chooseFile(page, ["bin"], "slacker");
  await page.getByTestId("slacker-ai-select").selectOption({ label: "Claude 3 Haiku" });
  await page.getByTestId("slacker-check").click();
  await expect(page.getByTestId("slacker-row-check-line")).toHaveText("Ready. Open Site Decoder.");
  expect(await noSideScroll(page)).toBe(true);
  await page.getByTestId("slacker-open-page").click();
  await expect(page.getByTestId("slacker-status")).toHaveText("Ready");
  expect(await noSideScroll(page)).toBe(true);
});

test("Start decoding runs the fake program through four stages and shows the report, the data and steps that can become an app", async ({ page, server }) => {
  await configure(server, { FAKE_SLACKER_DELAY_MS: "250" });
  await page.goto(appUrl(server, "intro=skip&view=slacker"));
  await expect(page.getByTestId("slacker-status")).toHaveText("Ready");
  // Review m7: cookie import is off by default and says what it really imports.
  await expect(page.getByTestId("slacker-cookies")).not.toBeChecked();
  await expect(page.getByTestId("slacker-cookies-note")).toHaveText("For pages behind a sign-in. Copies every site's sign-ins from Firefox.");
  // What the page does is said once (the intro is skipped here), so no second card repeats it.
  await expect(page.getByTestId("slacker-header")).toHaveCount(0);
  await expect(page.getByTestId("slacker-build")).toHaveText("Start decoding");

  await page.getByTestId("slacker-site").fill("https://example.test/reports");
  await page.getByTestId("slacker-goal").fill("read the capacity table for today");
  await expect(page.getByTestId("slacker-name")).toHaveAttribute("placeholder", "example_read_the_capacity_table");
  await page.getByTestId("slacker-build").click();

  for (const s of ["orient", "capture", "prove", "freeze"]) {
    await expect(page.getByTestId(`slacker-stage-${s}`)).toHaveAttribute("data-state", "done", { timeout: 15_000 });
  }
  await expect(page.getByTestId("slacker-end")).toHaveText("Finished.");
  // The program's raw output is under a closed fold.
  await expect(page.getByTestId("slacker-log")).toBeHidden();
  await expect(page.getByTestId("slacker-log-toggle")).toHaveText("Technical details");
  await page.getByTestId("slacker-log-toggle").click();
  await expect(page.getByTestId("slacker-log")).toContainText("## CAPTURE");

  await expect(page.getByTestId("slacker-impact")).toContainText("writes nothing");
  await page.getByTestId("slacker-tab-apis").click();
  await expect(page.getByTestId("slacker-api-row").first()).toContainText("https://example.test/");
  await page.getByTestId("slacker-tab-recipe").click();
  await expect(page.getByTestId("slacker-recipe-type")).toHaveText("Runs by itself");

  await page.getByTestId("slacker-results").getByTestId("slacker-export-btn").click();
  await page.getByTestId("slacker-results").getByTestId("slacker-add-mcp").click();
  await expect(page.getByTestId("slacker-results").getByTestId("slacker-added")).toContainText("off until you turn it on");

  // Saved steps: what it does is the title; the program's name for it is small, under it.
  const saved = page.locator('[data-testid="slacker-recipe"][data-name="example_read_the_capacity_table"]');
  await expect(saved).toBeVisible();
  await expect(saved.getByTestId("slacker-recipe-title")).toHaveText("Reads the capacity table for a date.");
  await expect(saved.getByTestId("slacker-recipe-name")).toHaveText("example_read_the_capacity_table");
  await expect(page.getByTestId("slacker-recipes-where")).not.toHaveAttribute("open", "");
  await expect(page.getByTestId("slacker-history-run")).toHaveCount(1);
});
