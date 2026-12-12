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
  page.on("request", (r) => { if (r.url().includes("/api/clis")) probes.push(r.url()); });
  await page.goto(`${base}/?token=${encodeURIComponent(token)}&intro=skip&view=connections`);
  await expect(page.getByTestId("setup-wizard")).toBeVisible();
  // A fresh home opens the five-step wizard on its first question, with its
  // five answers (Claude, ChatGPT, Gemini, Kiro, AWS Bedrock) and no demo AI.
  // One read only: the wizard is closed at once, before its own tool check
  // lands, because the guides below must still read "Not checked".
  await expect(page.getByTestId("setup-ai-list")).toHaveText(/^Claude.*ChatGPT \(Codex\).*Gemini.*Kiro.*AWS Bedrock((?!demo).)*$/is);
  await page.getByTestId("setup-close").click();
  await expect(page.getByTestId("connections-view")).toBeVisible();
  await expect(page.locator(".vs-connections-hero")).toHaveCSS("display", "grid");
  await expect(page.getByRole("group", { name: "Agent login guides" }).getByText("Not checked", { exact: true })).toHaveCount(4);
  // Tools board: on Connections it waits for a click (no probe on open), like the guides.
  await expect(page.getByTestId("tools-board")).toBeVisible();
  await expect(page.getByTestId("tools-board-status")).toHaveText("Not checked yet. Click Check all to start.");
  await expect(page.getByRole("article", { name: "Claude Code login guide" })).toContainText("/status");
  await page.getByRole("button", { name: /^Antigravity CLI/ }).click();
  await expect(page.getByRole("article", { name: "Antigravity CLI login guide" })).toContainText("agy");
  await page.getByRole("button", { name: /^Kiro CLI/ }).click();
  await expect(page.getByRole("article", { name: "Kiro CLI login guide" })).toContainText("kiro-cli login");
  expect(probes).toEqual([]);
  await page.getByRole("button", { name: /^Claude Code/ }).click();
  await page.getByTestId("connections-view").evaluate((el) => { el.scrollTop = 0; });
  await expect(page.locator(".vs-connections-hero")).toBeInViewport();
  if (process.env["VS_CAPTURE_UI"] === "1") await page.screenshot({ path: path.join(repo, "docs/screenshots/connections-desktop.png") });
  await page.getByRole("button", { name: "AWS & API access", exact: true }).click();
  await expect(page.getByText("aws configure sso", { exact: true })).toBeVisible();
  await expect(page.getByText(/aws sts get-caller-identity/)).toHaveCount(0);
  await page.getByLabel("Your existing AWS profile name").fill("x;echo unsafe");
  await expect(page.getByRole("alert")).toContainText("Do not paste a command");
  await expect(page.getByText(/aws sts get-caller-identity/)).toHaveCount(0);
  await page.getByLabel("Your existing AWS profile name").fill("");
  await page.getByRole("button", { name: "Organisation-managed account", exact: true }).click();
  await expect(page.getByText("Obtain temporary AWS credentials", { exact: true })).toBeVisible();
  await expect(page.getByText("aws configure sso", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Attachments & tools", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Attach deliberately. Review before enabling." })).toBeVisible();
  // The page no longer compares Studio with other products; docs/CONNECTIONS.md keeps a short note.
  await expect(page.getByText(/session control is not implemented/)).toHaveCount(0);
  await page.getByText("Workspace folders and files", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Open Files", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Agent CLIs", exact: true }).click();
  const width = () => page.evaluate(() => ({ viewport: innerWidth, body: document.documentElement.scrollWidth, content: document.querySelector('[data-testid="connections-view"]')!.scrollWidth, client: document.querySelector('[data-testid="connections-view"]')!.clientWidth }));
  expect((await width()).body).toBeLessThanOrEqual(1366);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".vs-nav-shell")).toBeHidden();
  const mobile = await width();
  expect(mobile.body).toBeLessThanOrEqual(mobile.viewport);
  expect(mobile.content).toBeLessThanOrEqual(mobile.client);
  if (process.env["VS_CAPTURE_UI"] === "1") await page.screenshot({ path: path.join(repo, "docs/screenshots/connections-mobile.png") });
  await page.getByTestId("nav-toggle").click();
  await page.getByRole("link", { name: /^Home/ }).click();
  await expect(page.getByTestId("home-view")).toBeVisible();
  await expect(page.getByTestId("home-ai-line")).toContainText("Chat has no real AI yet.");
  await expect(page.locator(".vs-workbench-hero")).toHaveCSS("display", "grid");
  await expect(page.locator(".vs-nav-shell")).toBeHidden();
  if (process.env["VS_CAPTURE_UI"] === "1") await page.screenshot({ path: path.join(repo, "docs/screenshots/home-workbench-mobile.png") });
  await page.setViewportSize({ width: 1366, height: 850 });
  if (process.env["VS_CAPTURE_UI"] === "1") await page.screenshot({ path: path.join(repo, "docs/screenshots/home-workbench.png") });
  await expect(page.getByTestId("home-primary")).toHaveText("Continue setup");
  await page.getByRole("link", { name: /^Connections/ }).click();
  await expect(page.getByTestId("connections-view")).toBeVisible();
  await expect(page.locator(".vs-connections-hero")).toHaveCSS("display", "grid");
  await page.setViewportSize({ width: 1366, height: 850 });
  await page.evaluate(() => localStorage.setItem("vault-studio.theme", "light"));
  await page.reload();
  if (await page.getByTestId("setup-close").isVisible()) await page.getByTestId("setup-close").click();
  await expect(page.getByTestId("connections-view")).toBeVisible();
  await expect(page.locator(".vs-connections-hero")).toHaveCSS("display", "grid");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  if (process.env["VS_CAPTURE_UI"] === "1") await page.screenshot({ path: path.join(repo, "docs/screenshots/connections-light.png") });
  expect(errors).toEqual([]);
  expect(probes).toEqual([]);
  const plugins = await (await page.request.get(`${base}/api/plugins`)).json();
  expect(plugins.plugins).toEqual([]);
  const config = await (await page.request.get(`${base}/api/config`)).json();
  expect(config.providers).toEqual({});
});
