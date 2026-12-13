/** Real empty server, no seeded providers, activities or mocked network responses. */
import { test, expect } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let home: string;
let child: ChildProcess;
let base: string;
let token: string;
if (process.platform === "win32") test.use({ channel: "msedge" });

test.beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-connections-fresh-"));
  child = spawn(process.execPath, [path.join(repo, "node_modules/tsx/dist/cli.mjs"), path.join(repo, "e2e/connections-boot.ts")], {
    cwd: repo, env: { ...process.env, VAULT_STUDIO_HOME: home }, stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    let buf = "";
    const timeout = setTimeout(() => reject(new Error("Empty server startup timed out")), 25000);
    child.on("error", (e) => { clearTimeout(timeout); reject(e); });
    child.on("exit", (code) => { clearTimeout(timeout); if (code) reject(new Error(`Server exited ${code}`)); });
    child.stderr?.on("data", (d) => process.stderr.write(d));
    child.stdout?.on("data", (d) => {
      buf += String(d);
      const line = buf.split("\n").find((l) => l.startsWith("CONNECTIONS_READY "));
      if (!line) return;
      clearTimeout(timeout);
      ({ base, token } = JSON.parse(line.slice("CONNECTIONS_READY ".length)));
      resolve();
    });
  });
});
test.afterAll(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 4000);
      child.once("exit", () => { clearTimeout(timeout); resolve(); });
      child.kill("SIGTERM");
    });
  }
  if (home) fs.rmSync(home, { recursive: true, force: true });
});

test("fresh connections, official guides, safe AWS commands and responsive navigation", async ({ page }) => {
  const errors: string[] = [];
  const probes: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // The tool check is GET /api/cli. Every one is counted: the page itself must never start one.
  const isToolCheck = (url: string): boolean => new URL(url).pathname === "/api/cli";
  page.on("request", (r) => { if (r.method() === "GET" && isToolCheck(r.url())) probes.push(r.url()); });
  // Settings runs one shared tool check each time it opens (lib/cli-status.ts);
  // an open that finds a check still in flight joins it and starts none. Those
  // are counted apart, so the totals below do not depend on how long a check
  // takes: with no AI tool installed it ends at once and every open starts one.
  let settingsChecks = 0;
  let beforeSettings = 0;
  const openSettingsFrom = async (rowTestId: string): Promise<void> => {
    beforeSettings = probes.length;
    await page.getByTestId(rowTestId).click();
  };
  const closeSettingsCounted = async (): Promise<void> => {
    await page.getByTestId("settings-close").click();
    const started = probes.length - beforeSettings;
    expect(started, "one Settings open starts at most one tool check").toBeLessThanOrEqual(1);
    settingsChecks += started;
  };
  // The setup wizard runs ONE tool check when it opens, and its result is
  // shared with this page. It used to race the assertions below ("Not
  // checked" turned into a real result mid-test). The real answer is held
  // back here until the unchecked state has been read, then let through
  // untouched: nothing is faked, only its timing is fixed.
  let releaseToolCheck!: () => void;
  const toolCheckHeld = new Promise<void>((resolve) => { releaseToolCheck = resolve; });
  await page.route((url) => isToolCheck(url.href), async (route) => {
    if (route.request().method() === "GET") await toolCheckHeld;
    await route.continue();
  });
  const wizardToolCheck = page.waitForRequest((r) => r.method() === "GET" && isToolCheck(r.url()));
  await page.goto(`${base}/?token=${encodeURIComponent(token)}&intro=skip&view=connections`);
  await expect(page.getByTestId("setup-wizard")).toBeVisible();
  // A fresh home opens the five-step wizard on its first question, with its
  // five answers (Claude, ChatGPT, Gemini, Kiro, AWS Bedrock) and no demo AI.
  await expect(page.getByTestId("setup-ai-list")).toHaveText(/^Claude.*ChatGPT \(Codex\).*Gemini.*Kiro.*AWS Bedrock((?!demo).)*$/is);
  // The wizard's check is in flight (and held) before the wizard is closed.
  const heldCheck = await wizardToolCheck;
  await page.getByTestId("setup-close").click();
  await expect(page.getByTestId("connections-view")).toBeVisible();
  // A plain page head: title, one help line, the data note. No slogan, no four-step strip.
  const head = page.getByTestId("connections-head");
  await expect(head.getByRole("heading", { level: 1 })).toHaveText("Connections");
  await expect(page.getByTestId("connections-help")).toHaveText("Connect the AI tools and services Studio can use.");
  await expect(page.getByTestId("connections-data-note")).toContainText("Know where your data goes.");
  await expect(page.getByTestId("connections-view")).not.toContainText("One workbench");
  await expect(page.getByRole("list", { name: "Connection workflow" })).toHaveCount(0);
  // Simple view (a fresh browser): the title, the help line, the data note and
  // the tool list only. No guides, and none of the words a new user cannot know.
  await expect(page.getByTestId("nav-show-all")).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("connections-guides")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Connection sections" })).toHaveCount(0);
  await expect(page.getByTestId("connections-view")).not.toContainText(/\b(providers?|agent CLIs?|MCP|sessions?|panes?)\b/i);
  await expect(page.getByTestId("connections-view")).not.toContainText(/Organisation|corporate|data classification|Guidance researched|ECC hooks|Studio host|Bring your own agent/i);
  // Show all tools adds the guides, behind one closed fold.
  await page.getByTestId("nav-show-all").click();
  const guides = page.getByTestId("connections-guides");
  await expect(guides).toBeVisible();
  await expect(guides).not.toHaveAttribute("open", "");
  await expect(page.getByRole("group", { name: "AI tool login guides" })).toHaveCount(0);
  await guides.locator("summary").first().click();
  await expect(guides.locator("summary").first()).toHaveText("Guides");
  await expect(page.getByRole("group", { name: "AI tool login guides" }).getByText("Not checked", { exact: true })).toHaveCount(4);
  await expect(guides).not.toContainText(/Organisation|corporate|data classification|Guidance researched|ECC hooks|Studio host|Bring your own agent/i);
  // Tools board: on Connections it waits for a click (no probe on open), like the guides.
  const board = page.getByTestId("tools-board");
  await expect(board).toBeVisible();
  await expect(page.getByTestId("tools-board-status")).toHaveText("Not checked yet. Click Check all to start.");
  // Tools are rows under plain group names, each with one button; no raw ids, no card grid.
  await expect(board.getByRole("heading", { name: "AI tools on this computer" })).toBeVisible();
  await expect(board.getByRole("heading", { name: "AI services with a key" })).toBeVisible();
  await expect(board.locator(".vs-tool-grid")).toHaveCount(0);
  for (const id of ["claude", "antigravity", "kiro", "codex"]) {
    const row = page.getByTestId(`tool-tile-${id}`);
    await expect(row.getByText("Not checked", { exact: true })).toBeVisible();
    await expect(row.getByRole("button")).toHaveCount(1);
  }
  await expect(board).not.toContainText(/: no key|Saved ·/);
  await expect(page.getByTestId("tools-check-all")).toBeEnabled();
  // Now let the wizard's check through. It was the only one so far.
  releaseToolCheck();
  await heldCheck.response();
  expect(probes).toHaveLength(1);
  await expect(page.getByRole("article", { name: "Claude Code login guide" })).toContainText("/status");
  await page.getByRole("button", { name: /^Antigravity CLI/ }).click();
  await expect(page.getByRole("article", { name: "Antigravity CLI login guide" })).toContainText("agy");
  await page.getByRole("button", { name: /^Kiro CLI/ }).click();
  await expect(page.getByRole("article", { name: "Kiro CLI login guide" })).toContainText("kiro-cli login");
  // Opening the three guides started no further check.
  expect(probes).toHaveLength(1);
  await page.getByRole("button", { name: /^Claude Code/ }).click();
  await page.getByTestId("connections-view").evaluate((el) => { el.scrollTop = 0; });
  await expect(page.getByTestId("connections-head")).toBeInViewport();
  await page.getByRole("button", { name: "AWS & API access", exact: true }).click();
  await expect(page.getByText("aws configure sso", { exact: true })).toBeVisible();
  await expect(page.getByText(/aws sts get-caller-identity/)).toHaveCount(0);
  await page.getByLabel("Your existing AWS profile name").fill("x;echo unsafe");
  await expect(page.getByRole("alert")).toContainText("Do not paste a command");
  await expect(page.getByText(/aws sts get-caller-identity/)).toHaveCount(0);
  await page.getByLabel("Your existing AWS profile name").fill("my-profile");
  await expect(page.getByText("aws sts get-caller-identity --profile my-profile", { exact: true })).toBeVisible();
  await page.getByLabel("Your existing AWS profile name").fill("");
  // One AWS guide, for a person with their own account: no account-type choice.
  await expect(page.getByRole("heading", { name: "Use your own AWS account." })).toBeVisible();
  await expect(page.getByRole("group", { name: "AWS setup guidance" })).toHaveCount(0);
  await page.getByRole("button", { name: "Attachments & tools", exact: true }).click();
  await expect(guides.getByText("Apps and tools", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Attach deliberately. Review before enabling." })).toBeVisible();
  // The page no longer compares Studio with other products; docs/CONNECTIONS.md keeps a short note.
  await expect(page.getByText(/session control is not implemented/)).toHaveCount(0);
  await page.getByText("Workspace folders and files", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Open Files", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "AI tools on this computer", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Sign in to an AI tool." })).toBeVisible();
  // Back to Simple view: the guides go, the list stays.
  await page.getByTestId("nav-show-all").click();
  await expect(guides).toHaveCount(0);
  await expect(board).toBeVisible();
  // With no guides on the page, a row's button opens its place in Settings.
  await openSettingsFrom("tool-open-mcp");
  await expect(page.getByTestId("settings-section-panel-apps")).toBeVisible();
  await expect(page.getByTestId("mcp-import-panel")).toHaveCount(0);
  await closeSettingsCounted();
  await expect(page.getByTestId("settings-section-panel-apps")).toHaveCount(0);
  // The Skills row lands on Skills (under Advanced) and leaves Site Decoder's settings hidden.
  await openSettingsFrom("tool-open-skills");
  await expect(page.getByTestId("skills-settings")).toBeInViewport();
  await expect(page.getByTestId("slacker-settings")).toHaveCount(0);
  await closeSettingsCounted();
  await expect(page.getByTestId("skills-settings")).toHaveCount(0);
  const width = () => page.evaluate(() => ({ viewport: innerWidth, body: document.documentElement.scrollWidth, content: document.querySelector('[data-testid="connections-view"]')!.scrollWidth, client: document.querySelector('[data-testid="connections-view"]')!.clientWidth }));
  expect((await width()).body).toBeLessThanOrEqual(1366);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".vs-nav-shell")).toBeHidden();
  const mobile = await width();
  expect(mobile.body).toBeLessThanOrEqual(mobile.viewport);
  expect(mobile.content).toBeLessThanOrEqual(mobile.client);
  await page.getByTestId("nav-toggle").click();
  await page.getByRole("link", { name: /^Home/ }).click();
  await expect(page.getByTestId("home-view")).toBeVisible();
  await expect(page.getByTestId("home-ai-line")).toContainText("Chat has no real AI yet.");
  await expect(page.locator(".vs-workbench-hero")).toHaveCSS("display", "grid");
  await expect(page.locator(".vs-nav-shell")).toBeHidden();
  await page.setViewportSize({ width: 1366, height: 850 });
  await expect(page.getByTestId("home-primary")).toHaveText("Continue setup");
  await page.getByRole("link", { name: /^Connections/ }).click();
  await expect(page.getByTestId("connections-view")).toBeVisible();
  await expect(page.getByTestId("connections-head")).toBeVisible();
  await page.setViewportSize({ width: 1366, height: 850 });
  await page.evaluate(() => localStorage.setItem("vault-studio.theme", "light"));
  await page.reload();
  if (await page.getByTestId("setup-close").isVisible()) await page.getByTestId("setup-close").click();
  await expect(page.getByTestId("connections-view")).toBeVisible();
  await expect(page.getByTestId("connections-head")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(errors).toEqual([]);
  // Outside the two Settings opens, the only tool checks in the whole visit
  // are the wizard's own: one when it first opened and at most one more if it
  // opened again after the reload. Connections and Home started none.
  expect(probes.length - settingsChecks).toBeLessThanOrEqual(2);
  const plugins = await (await page.request.get(`${base}/api/plugins`)).json();
  expect(plugins.plugins).toEqual([]);
  const config = await (await page.request.get(`${base}/api/config`)).json();
  expect(config.providers).toEqual({});
});
