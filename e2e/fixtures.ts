/**
 * e2e/fixtures.ts — a worker-scoped `server` fixture. It spawns e2e/boot.ts via
 * tsx with a fresh temp VAULT_STUDIO_HOME, waits for the READY line, and exposes
 * { baseURL, token, home, restart }. restart() stops the child and starts a new
 * one against the SAME home (used by the "persists across restart" test). On
 * teardown the child is killed and the temp dirs are removed.
 */
import { test as base, expect } from "@playwright/test";
import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ADVANCED_KEY, DESTINATIONS, destinationOf, type AppView } from "../web/src/lib/views";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// tsx's CLI run through node: node_modules/.bin/tsx is a shell shim that
// Windows cannot spawn directly (same approach as navigation-server.ts).
const tsxCli = path.join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs");
const bootScript = path.join(repoRoot, "e2e", "boot.ts");

export interface ServerHandle {
  baseURL: string;
  token: string;
  home: string;
  root: string;
  /**
   * Restart the server against the SAME home. By default it binds a fresh free
   * port; `samePort: true` rebinds the current port so an already-open page
   * (and its EventSource auto-reconnect) talks to the restarted server at the
   * same origin.
   */
  restart: (opts?: { samePort?: boolean }) => Promise<{ baseURL: string; token: string }>;
  /** Wave 1: everything the CURRENT server process wrote to stdout/stderr (e.g. "plugin rejected"). */
  logs: () => string;
}

interface Started {
  child: ChildProcess;
  port: number;
  token: string;
  /** stdout + stderr of this child, accumulated. */
  output: string[];
}

/**
 * The server's environment: the runner's, without any cloud credential. The
 * app reads every provider's model list at start (model picker design D9), so
 * the unconfigured bedrock / anthropic entries must fail fast and offline:
 * no AWS profile, keys, files or instance metadata, and no API keys.
 */
function serverEnv(home: string, root: string, port: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, VAULT_STUDIO_HOME: home, WORKSPACE_ROOT: root, PORT: String(port) };
  for (const k of ["AWS_PROFILE", "AWS_DEFAULT_PROFILE", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_WEB_IDENTITY_TOKEN_FILE", "AWS_ROLE_ARN", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"]) delete env[k];
  env.AWS_CONFIG_FILE = path.join(home, "no-aws-config");
  env.AWS_SHARED_CREDENTIALS_FILE = path.join(home, "no-aws-credentials");
  env.AWS_EC2_METADATA_DISABLED = "true";
  return env;
}

function startChild(home: string, root: string, port = 0): Promise<Started> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [tsxCli, bootScript], {
      env: serverEnv(home, root, port),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let buf = "";
    const output: string[] = [];
    const timeout = setTimeout(() => reject(new Error("server did not become ready in time")), 30_000);
    child.stdout!.on("data", (d: Buffer) => {
      output.push(d.toString("utf8"));
      buf += d.toString("utf8");
      const line = buf.split("\n").find((l) => l.startsWith("VAULT_E2E_READY "));
      if (line) {
        clearTimeout(timeout);
        const info = JSON.parse(line.slice("VAULT_E2E_READY ".length)) as { port: number; token: string };
        resolve({ child, port: info.port, token: info.token, output });
      }
    });
    child.stderr!.on("data", (d: Buffer) => {
      output.push(d.toString("utf8"));
      process.stderr.write(`[boot] ${d.toString("utf8")}`);
    });
    child.on("error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });
    child.on("exit", (code) => {
      if (code && code !== 0) reject(new Error(`boot exited with code ${code}`));
    });
  });
}

function stopChild(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode) return resolve();
    child.once("exit", () => resolve());
    child.kill("SIGTERM");
    setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
      resolve();
    }, 4000);
  });
}

/**
 * Where the per-test home and workspace root go. The folder picker (by design)
 * never lists a hidden folder under $HOME, so a TMPDIR such as ~/.cache/… or
 * ~/.kiro/… would make the Folders step unpickable; fall back to /tmp then.
 */
export function e2eTmpBase(): string {
  const t = os.tmpdir();
  const home = os.homedir();
  const rel = path.relative(home, t);
  const hiddenUnderHome = rel && !rel.startsWith("..") && !path.isAbsolute(rel) && rel.split(path.sep).some((seg) => seg.startsWith("."));
  return hiddenUnderHome && process.platform !== "win32" ? "/tmp" : t;
}

export const test = base.extend<{ server: ServerHandle }>({
  server: async ({}, use) => {
    const home = fs.mkdtempSync(path.join(e2eTmpBase(), "vs-e2e-home-"));
    const root = fs.mkdtempSync(path.join(e2eTmpBase(), "vs-e2e-root-"));
    let current = await startChild(home, root);

    const handle: ServerHandle = {
      baseURL: `http://127.0.0.1:${current.port}`,
      token: current.token,
      home,
      root,
      async restart(opts) {
        const port = opts?.samePort ? current.port : 0;
        await stopChild(current.child);
        current = await startChild(home, root, port);
        handle.baseURL = `http://127.0.0.1:${current.port}`;
        handle.token = current.token;
        return { baseURL: handle.baseURL, token: handle.token };
      },
      logs: () => current.output.join(""),
    };

    await use(handle);

    await stopChild(current.child);
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  },
  // The rail is the six-page Simple view (lib/views.ts SIMPLE_VIEWS) until
  // "Show all tools" is pressed. These specs drive every tool, so each page starts with that
  // choice already made; a spec that clears storage gets the simple rail back.
  page: async ({ page }, use) => {
    await page.addInitScript((key) => {
      try {
        if (window.localStorage.getItem(key) === null) window.localStorage.setItem(key, "1");
      } catch {
        /* storage unavailable: the app falls back to the simple rail */
      }
    }, ADVANCED_KEY);
    await use(page);
  },
});

export { expect };

/**
 * Watch a page's own data requests so a spec can wait until they are done,
 * instead of sleeping for a fixed time. Call it BEFORE the navigation. The
 * returned function resolves once no fetch is in flight and none started or
 * ended for `quietMs`. The event stream is left out: it never ends, which is
 * why "networkidle" cannot be used here.
 */
export function trackLoads(page: import("@playwright/test").Page, quietMs = 400): () => Promise<void> {
  const pending = new Set<import("@playwright/test").Request>();
  let lastChange = Date.now();
  const counted = (r: import("@playwright/test").Request): boolean => r.resourceType() === "fetch" || r.resourceType() === "xhr";
  const done = (r: import("@playwright/test").Request): void => {
    if (pending.delete(r)) lastChange = Date.now();
  };
  page.on("request", (r) => {
    if (!counted(r)) return;
    pending.add(r);
    lastChange = Date.now();
  });
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  return async () => {
    await expect
      .poll(() => pending.size === 0 && Date.now() - lastChange >= quietMs, { message: "the page's data requests did not finish", timeout: 20_000 })
      .toBe(true);
  };
}

/**
 * The app URL with the ?token= bootstrap. Wave 1: a fresh tab now lands on
 * Home behind the opening intro, so by default this opens the CHAT view with
 * the intro skipped (what every pre-wave-1 spec drives); home.spec.ts passes
 * its own params to exercise the landing and the intro.
 */
export function appUrl(server: { baseURL: string; token: string }, params = "intro=skip&view=chat"): string {
  return `${server.baseURL}/?token=${server.token}&e2e=1${params ? `&${params}` : ""}`;
}

/** Navigate to the app (chat view, no intro), authenticating via the ?token= bootstrap, and wait. */
export async function gotoApp(
  page: import("@playwright/test").Page,
  server: { baseURL: string; token: string },
): Promise<void> {
  await page.goto(appUrl(server));
  await page.getByTestId("sidebar").waitFor({ state: "visible" });
}

/**
 * Phase B navigation (2026-10-24 e2e repair): Settings is a DESTINATION page
 * (`view-settings`), not a dialog with a `settings-button` / `settings-close`
 * pair, and the Work views (Command Centre, Builds, CI Engine, …) sit under
 * the Work destination, which must be opened first. These helpers are what
 * every spec uses so a future nav change is one edit here.
 */
export async function openSettings(page: import("@playwright/test").Page): Promise<void> {
  await page.getByTestId("view-settings").click();
  await page.getByTestId("settings-page").waitFor({ state: "visible" });
}

export type SettingsTabName = "tools" | "workspace" | "assistant" | "look";

/**
 * Settings shows one tab at a time, each with Basics open and an Advanced
 * fold closed. Show `tab` (Settings must be open) and, with `advanced`, open its fold.
 */
export async function openSettingsTab(page: import("@playwright/test").Page, tab: SettingsTabName, advanced = false): Promise<void> {
  await page.getByTestId(`settings-index-${tab}`).click();
  await page.getByTestId(`settings-group-${tab}`).waitFor({ state: "visible" });
  if (!advanced) return;
  const fold = page.getByTestId(`settings-advanced-${tab}`);
  if ((await fold.getAttribute("open")) === null) await page.getByTestId(`settings-advanced-toggle-${tab}`).click();
  await page.getByTestId(`settings-advanced-${tab}`).and(page.locator("[open]")).waitFor({ state: "visible" });
}

export type SettingsSectionName = "ai" | "apps" | "folders" | "notes" | "safety" | "agents" | "appearance" | "phone";

/** Show one Basics section from the left list (Settings must be open); its tab is shown too. */
export async function openSettingsSection(page: import("@playwright/test").Page, section: SettingsSectionName): Promise<void> {
  const link = page.getByTestId(`settings-section-${section}`);
  // On a phone only the open tab lists its sections: show the tab first.
  if (!(await link.isVisible())) {
    const tab = (await link.locator("xpath=ancestor::div[contains(@class,'vs-settings-tab-block')]//button[@role='tab']").getAttribute("data-testid")) ?? "";
    await page.getByTestId(tab).click();
  }
  await link.click();
  await page.getByTestId(`settings-section-panel-${section}`).waitFor({ state: "visible" });
}

/** Leave Settings for the chat view (the page unmounts, so a reopen re-reads saved state). */
/**
 * A browser where the user already turned Voice commands on (a later choice
 * made in the page is kept). While it is off its page, menu entry, overlay
 * and hotkey are all off, so a spec that drives it calls this before goto.
 */
export async function voiceCommandsOn(page: import("@playwright/test").Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      if (window.localStorage.getItem("vault-studio.jarvis") === null) window.localStorage.setItem("vault-studio.jarvis", JSON.stringify({ orb: true, hotkey: true, voice: true }));
    } catch {
      /* storage unavailable: the app keeps Voice commands off */
    }
  });
}

export async function closeSettings(page: import("@playwright/test").Page): Promise<void> {
  await page.getByTestId("view-chat").click();
  await page.getByTestId("chat-view").waitFor({ state: "visible" });
}

/** Open a view that lives under the Work destination (command-centre, builds, ci-engine, …). */
export async function openWorkView(page: import("@playwright/test").Page, id: string): Promise<void> {
  await page.getByTestId("nav-dest-work").click();
  await page.getByTestId(`view-${id}`).click();
}

/**
 * Open ANY view by id: a single-view destination (home, chat, connections,
 * settings) is one click on `view-<id>`; a nested view (brief, insights,
 * builds, …) needs its destination (`nav-dest-<dest>`) opened first. The map
 * is the app's own DESTINATIONS, so a moved view is one edit in views.ts.
 */
export async function openView(page: import("@playwright/test").Page, id: AppView): Promise<void> {
  const dest = destinationOf(id);
  if (dest.views.length === 1 && dest.overlays.length === 0) {
    await page.getByTestId(`view-${id}`).click();
    return;
  }
  const link = page.getByTestId(`view-${id}`);
  if (!(await link.isVisible().catch(() => false))) await page.getByTestId(`nav-dest-${dest.id}`).click();
  await link.click();
}

/** Open an overlay dialog (automations, lessons, usage): its `<id>-button` sits under its destination. */
export async function openOverlay(page: import("@playwright/test").Page, id: "automations" | "lessons" | "usage"): Promise<void> {
  const dest = DESTINATIONS.find((d) => d.overlays.includes(id))!;
  const btn = page.getByTestId(`${id}-button`);
  if (!(await btn.isVisible().catch(() => false))) await page.getByTestId(`nav-dest-${dest.id}`).click();
  await btn.click();
}
