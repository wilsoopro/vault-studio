/**
 * e2e/settings-confirms.spec.ts — the Settings actions that ask once before
 * they remove something: Cancel keeps the item, in the page and on the
 * server. (The AWS keys confirm has its Cancel path in settings.spec.ts.)
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test, expect, gotoApp, openSettings, openSettingsSection, openSettingsTab, type ServerHandle } from "./fixtures";

const headers = (server: ServerHandle) => ({ "x-vault-token": server.token, "content-type": "application/json" });

async function getJson<T>(server: ServerHandle, route: string): Promise<T> {
  const res = await fetch(`${server.baseURL}/api${route}`, { headers: headers(server) });
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}

async function putJson(server: ServerHandle, route: string, body: unknown): Promise<void> {
  const res = await fetch(`${server.baseURL}/api${route}`, { method: "PUT", headers: headers(server), body: JSON.stringify(body) });
  expect(res.status, await res.text()).toBe(200);
}

const rootPaths = async (server: ServerHandle): Promise<string[]> => (await getJson<{ roots: { path: string }[] }>(server, "/config/roots")).roots.map((r) => r.path);

test.describe("Settings confirms: Cancel keeps the item", () => {
  test("Remove this folder: Cancel keeps the folder, then confirming removes it", async ({ page, server }) => {
    const extra = fs.realpathSync(fs.mkdtempSync(path.join(path.dirname(server.root), "vs-extra-root-")));
    try {
      await putJson(server, "/config/roots", { workspaceRoots: [server.root, extra] });
      await gotoApp(page, server);
      await openSettings(page);
      await openSettingsSection(page, "folders");
      const row = page.getByTestId("folders-roots").locator("li", { hasText: extra });
      await expect(row).toHaveCount(1);

      await row.getByRole("button", { name: "Remove this folder" }).click();
      await expect(page.getByTestId("folders-remove-confirm")).toBeVisible();
      await page.getByTestId("folders-remove-confirm-cancel").click();

      await expect(page.getByTestId("folders-remove-confirm")).toHaveCount(0);
      await expect(row).toHaveCount(1);
      expect(await rootPaths(server)).toContain(extra);

      await row.getByRole("button", { name: "Remove this folder" }).click();
      await page.getByTestId("folders-remove-confirm-confirm").click();
      await expect(row).toHaveCount(0);
      expect(await rootPaths(server)).not.toContain(extra);
    } finally {
      fs.rmSync(extra, { recursive: true, force: true });
    }
  });

  test("Remove this code project: Cancel keeps it in the list", async ({ page, server }) => {
    const project = path.join(server.root, "code-project-kept");
    fs.mkdirSync(project);
    execFileSync("git", ["init", "--quiet", project]);
    await putJson(server, "/config/sync", { repos: [project] });
    await gotoApp(page, server);
    await openSettings(page);
    await openSettingsTab(page, "workspace", true);
    const row = page.getByTestId("folders-sync-repo").filter({ hasText: project });
    await expect(row).toHaveCount(1);

    await row.getByRole("button", { name: "Remove this code project" }).click();
    await expect(page.getByTestId("folders-sync-remove-confirm")).toBeVisible();
    await page.getByTestId("folders-sync-remove-confirm-cancel").click();

    await expect(page.getByTestId("folders-sync-remove-confirm")).toHaveCount(0);
    await expect(row).toHaveCount(1);
    const saved = JSON.parse(fs.readFileSync(path.join(server.home, "config.json"), "utf8")) as { sync?: { repos: string[] } };
    expect(saved.sync?.repos).toEqual([project]);
  });

  test("Delete this agent: Cancel keeps the agent", async ({ page, server }) => {
    await gotoApp(page, server);
    await openSettings(page);
    await openSettingsSection(page, "agents");
    await page.getByTestId("agent-load-coder").click();

    await page.getByTestId("agent-delete").click();
    await expect(page.getByTestId("agent-delete-confirm")).toBeVisible();
    await page.getByTestId("agent-delete-confirm-cancel").click();

    await expect(page.getByTestId("agent-delete-confirm")).toHaveCount(0);
    await expect(page.getByTestId("agent-load-coder")).toBeVisible();
    await expect(page.getByTestId("agent-name")).toHaveValue("coder");
    const agents = await getJson<{ name: string }[] | { agents: { name: string }[] }>(server, "/agents");
    const names = (Array.isArray(agents) ? agents : agents.agents).map((a) => a.name);
    expect(names).toContain("coder");
  });

  test("Sign this phone out: Cancel keeps the phone signed in; confirming ends its sign-in at once", async ({ page, server, browser }) => {
    await gotoApp(page, server);
    await openSettings(page);
    await openSettingsSection(page, "phone");
    const made = page.waitForResponse((r) => r.url().endsWith("/api/pair") && r.request().method() === "POST");
    await page.getByTestId("pair-start").click();
    const { url } = (await (await made).json()) as { url: string };
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const p = await phone.newPage();
      await p.goto(url);
      await expect(p.getByTestId("sidebar")).toBeAttached();
      const phoneConfig = () => p.evaluate(async () => (await fetch("/api/config")).status);
      expect(await phoneConfig()).toBe(200);
      await page.getByTestId("paired-devices-refresh").click();
      const row = page.getByTestId("paired-device-row");
      await expect(row).toHaveCount(1);

      await row.getByTestId("paired-device-revoke").click();
      await expect(page.getByTestId("paired-device-confirm")).toBeVisible();
      await page.getByTestId("paired-device-confirm-cancel").click();

      await expect(page.getByTestId("paired-device-confirm")).toHaveCount(0);
      await expect(row).toHaveCount(1);
      expect(await phoneConfig()).toBe(200);

      await row.getByTestId("paired-device-revoke").click();
      await page.getByTestId("paired-device-confirm-confirm").click();
      await expect(page.getByTestId("paired-devices-empty")).toBeVisible();
      // "It stops working on that phone at once": the phone's very next request is refused.
      expect(await phoneConfig()).toBe(401);
    } finally {
      await phone.close();
    }
  });
});
