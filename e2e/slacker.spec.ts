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
import { test, expect, appUrl, type ServerHandle } from "./fixtures";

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

test("unconfigured, the Site Decoder tab says so and points at Settings", async ({ page, server }) => {
  await page.goto(appUrl(server, "intro=skip&view=slacker"));
  await expect(page.getByRole("heading", { level: 2, name: "Site Decoder" })).toBeVisible();
  await expect(page.getByTestId("slacker-status")).toHaveText("Not configured");
  // The not-ready notice is now a setup checklist with a Finish setup button.
  await expect(page.getByTestId("slacker-not-ready")).toContainText("Point Studio at the Slacker program");
  await expect(page.getByTestId("slacker-build")).toBeDisabled();
  await page.getByTestId("slacker-setup-open").click();
  // Phase B: openSettingsAt now lands on the Settings PAGE scrolled to the Site
  // Decoder section (the legacy settings dialog / .vs-settings-card is gone).
  await expect(page.getByTestId("settings-page")).toBeVisible();
  await expect(page.getByTestId("slacker-settings")).toBeVisible();
  await expect(page.getByTestId("slacker-settings").getByRole("heading", { level: 3 })).toHaveText("Site Decoder (Slacker CLI)");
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
