/**
 * e2e/tools-board.spec.ts — Settings > Tools & connections, in a real
 * browser: the index and four groups, the board checks on open (local checks
 * only: no model list, no prompt), a tile's Set up lands on its existing
 * editor, Install/Sign in only show commands, and the one-prompt test asks
 * before it sends. Screenshots go to $VS_SHOT_DIR when set.
 */
import path from "node:path";
import { test, expect, appUrl } from "./navigation-server";

const shotDir = process.env["VS_SHOT_DIR"];
async function shot(page: import("@playwright/test").Page, name: string): Promise<void> {
  if (shotDir) await page.screenshot({ path: path.join(shotDir, name), fullPage: false });
}

test("Settings opens on Tools & connections with an index and honest status", async ({ page, server }) => {
  const calls: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/api/")) calls.push(`${r.method()} ${u.pathname}`);
  });
  await page.goto(appUrl(server, "intro=skip&view=settings"));
  await expect(page.getByTestId("settings-index")).toBeVisible();
  // Real tabs: one of the four groups shows at a time, Tools & connections first.
  await expect(page.getByTestId("settings-group-tools")).toBeVisible();
  for (const g of ["workspace", "assistant", "look"]) await expect(page.getByTestId(`settings-group-${g}`)).toBeHidden();
  // The board of every tool sits under Advanced; it still checks on open.
  await expect(page.getByTestId("tools-board")).toBeHidden();
  await page.getByTestId("settings-advanced-toggle-tools").click();
  const board = page.getByTestId("tools-board");
  await expect(board).toBeVisible();
  await expect(page.getByTestId("tools-board-status")).toContainText("Checked at", { timeout: 20_000 });
  // Opening Settings ran local checks only: no model list, and never a prompt.
  expect(calls).toContain("GET /api/tools/aws");
  expect(calls.filter((c) => c === "GET /api/cli")).toHaveLength(1);
  expect(calls).not.toContain("POST /api/providers/test");
  expect(calls).not.toContain("POST /api/providers/test-chat");
  for (const id of ["claude", "antigravity", "kiro", "codex", "bedrock", "anthropic", "openai", "mcp"]) {
    await expect(page.getByTestId(`tool-tile-${id}`).locator(".vs-connection-status")).not.toHaveText("");
  }
  await expect(board.locator("input")).toHaveCount(0);
  await shot(page, "settings-tools-board.png");

  // Set up on a CLI tile lands on that CLI's existing row.
  await page.getByTestId("tool-open-kiro").click();
  await expect(page.getByTestId("cli-row-kiro")).toBeInViewport();

  // The index switches to a tab.
  await page.getByTestId("settings-index-look").click();
  await expect(page.getByTestId("appearance-section")).toBeInViewport();
});

test("Install and Sign in only show commands; the one-prompt test asks first", async ({ page, server }) => {
  await page.goto(appUrl(server, "intro=skip&view=settings"));
  await page.getByTestId("settings-advanced-toggle-tools").click();
  await expect(page.getByTestId("tools-board-status")).toContainText("Checked at", { timeout: 20_000 });
  const tiles = ["claude", "antigravity", "kiro", "codex"];
  let opened = false;
  for (const id of tiles) {
    const install = page.getByTestId(`tool-install-${id}`);
    const signin = page.getByTestId(`tool-signin-${id}`);
    if (await install.count()) {
      await install.click();
      await expect(page.getByTestId(`tool-install-help-${id}`)).toContainText("Official install page");
      opened = true;
      break;
    }
    if (await signin.count()) {
      await signin.click();
      await expect(page.getByTestId(`tool-signin-help-${id}`)).toContainText("never sees or stores");
      opened = true;
      break;
    }
  }
  expect(opened).toBe(true);
  await shot(page, "settings-tools-install.png");

  // The one-prompt test never sends without a yes: either it asks (model known),
  // or it says what is missing. Cancel sends nothing.
  const sent: string[] = [];
  page.on("request", (r) => { if (new URL(r.url()).pathname === "/api/providers/test-chat") sent.push(r.url()); });
  await page.getByTestId("tool-open-bedrock").click();
  await expect(page.getByTestId("providers-section")).toBeInViewport();
  const btn = page.locator('[data-testid^="provider-chat-test-"]').first();
  const name = (await btn.getAttribute("data-testid"))!.replace("provider-chat-test-", "");
  await btn.click();
  const dialog = page.getByTestId("provider-chat-test-confirm");
  if (await dialog.count()) {
    await expect(dialog).toContainText("may cost a small amount");
    await shot(page, "settings-one-prompt-confirm.png");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
  } else {
    await expect(page.getByTestId(`provider-test-result-${name}`)).toContainText(/Pick a model first|Press Save changes first/);
  }
  expect(sent).toEqual([]);
});

test("the MCP tile's Import from Kiro opens the import panel, and the five public presets are listed", async ({ page, server }) => {
  await page.goto(appUrl(server, "intro=skip&view=settings"));
  await page.getByTestId("settings-advanced-toggle-tools").click();
  await expect(page.getByTestId("tools-board")).toBeVisible();
  await page.getByTestId("tool-extra-mcp").click();
  // The import panel is open, on Kiro, without another click.
  const panel = page.getByTestId("mcp-import-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toBeInViewport();
  await expect(page.getByTestId("mcp-import-kiro")).toHaveAttribute("aria-pressed", "true");
  // The built-in public presets are listed below.
  for (const id of ["ms365-outlook", "google-workspace", "aws-account", "github", "slack"]) {
    await expect(page.getByTestId(`mcp-preset-${id}`)).toBeVisible();
  }
});
