/**
 * e2e/userscripts-pack.spec.ts — package E in the browser: Import pack shows
 * a dry-run summary and writes nothing until Import is clicked; the imported
 * script then has a "How to install" panel with the three steps and its
 * @match sites; Export pack downloads a pack without the bundled sensor.
 */
import { test, expect, appUrl } from "./fixtures";

const SOURCE = [
  "// ==UserScript==",
  "// @name         Pack demo",
  "// @version      1.0.0",
  "// @match        https://example.com/*",
  "// @grant        none",
  "// ==/UserScript==",
  "document.title += ' (demo)';",
  "",
].join("\n");
const PACK = { schema: "vault-studio/userscripts", version: 1, exportedAt: "2026-01-01T00:00:00.000Z", scripts: [{ id: "pack-demo", name: "Pack demo", description: "A demo script.", source: SOURCE }, { id: "vault-capture", name: "Sensor", source: SOURCE }] };

test("Import pack dry-runs, imports, and the row explains how to install; Export pack downloads", async ({ page, server }) => {
  await page.goto(appUrl(server, "intro=skip&view=userscripts"));
  await expect(page.getByTestId("userscripts-intro")).toContainText("A userscript is");

  await page.getByTestId("userscripts-import-file").setInputFiles({ name: "demo.pack.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(PACK)) });
  const preview = page.getByTestId("userscripts-pack-preview");
  await expect(preview).toContainText("1 would be imported");
  await expect(preview).toContainText("bundled sensor is never imported");
  await expect(page.locator('[data-testid="userscript-row"][data-script-id="pack-demo"]')).toHaveCount(0);

  await page.getByTestId("userscripts-pack-confirm").click();
  await expect(page.getByTestId("userscripts-pack-status")).toContainText("Imported 1 script(s)");
  const row = page.locator('[data-testid="userscript-row"][data-script-id="pack-demo"]');
  await expect(row).toContainText("Pack demo");
  await expect(row.getByTestId("userscript-install")).toHaveAttribute("href", "/api/userscripts/pack-demo.user.js");

  const howto = row.getByTestId("userscript-howto");
  await howto.locator("summary").click();
  await expect(howto).toContainText("Tampermonkey");
  await expect(howto).toContainText("shows 1");
  await expect(howto).toContainText("https://example.com/*");

  const download = page.waitForEvent("download");
  await page.getByTestId("userscripts-export").click();
  const file = await (await download).path();
  const { readFileSync } = await import("node:fs");
  const exported = JSON.parse(readFileSync(file, "utf8")) as { scripts: { id: string }[] };
  expect(exported.scripts.map((s) => s.id)).toEqual(["pack-demo"]);
});
