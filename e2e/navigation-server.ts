/** Windows-safe server fixture for navigation.spec.ts (spawns tsx through node; does not touch the shared fixtures). */
import { test as base, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
type Srv = { baseURL: string; token: string };

export const test = base.extend<{ server: Srv }, object>({
  server: async ({}, use) => {
    // Under the OS temp folder unless NAV_TMP overrides it.
    const tmp = process.env["NAV_TMP"] ?? os.tmpdir();
    fs.mkdirSync(tmp, { recursive: true });
    const home = fs.mkdtempSync(path.join(tmp, "vs-nav-home-"));
    const root = fs.mkdtempSync(path.join(tmp, "vs-nav-root-"));
    const child: ChildProcess = spawn(process.execPath, [path.join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs"), path.join(repoRoot, "e2e", "boot.ts")], {
      env: { ...process.env, VAULT_STUDIO_HOME: home, WORKSPACE_ROOT: root, PORT: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const info = await new Promise<Srv>((resolve, reject) => {
      let buf = "";
      const t = setTimeout(() => reject(new Error("server not ready")), 40_000);
      child.stdout!.on("data", (d: Buffer) => {
        buf += d.toString("utf8");
        const line = buf.split("\n").find((l) => l.startsWith("VAULT_E2E_READY "));
        if (line) {
          clearTimeout(t);
          const j = JSON.parse(line.slice(16)) as { port: number; token: string };
          resolve({ baseURL: `http://127.0.0.1:${j.port}`, token: j.token });
        }
      });
      child.stderr!.on("data", (d: Buffer) => process.stderr.write(`[boot] ${d.toString("utf8")}`));
      child.on("exit", (c) => c && reject(new Error(`boot exited ${c}`)));
    });
    await use(info);
    // Wait for the server to exit before deleting its home (Windows keeps open files locked).
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", () => resolve());
      child.kill();
      setTimeout(resolve, 5000);
    });
    for (const dir of [home, root]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  },
});
export { expect };

export function appUrl(s: Srv, params = "intro=skip&view=chat"): string {
  return `${s.baseURL}/?token=${s.token}&e2e=1${params ? `&${params}` : ""}`;
}
/**
 * Start the page with "Show all tools" already chosen (the menu's eight
 * destinations), unless the browser holds a choice. Without this a page gets
 * the six-page Simple view, as a new user does.
 */
export async function showAllTools(page: import("@playwright/test").Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      if (window.localStorage.getItem("vault-studio.show-all-tools") === null) window.localStorage.setItem("vault-studio.show-all-tools", "1");
    } catch {
      /* storage unavailable: the app falls back to the Simple view */
    }
  });
}
export async function gotoApp(page: import("@playwright/test").Page, s: Srv): Promise<void> {
  await page.goto(appUrl(s));
  await page.getByTestId("chat-view").waitFor({ state: "visible" });
}
