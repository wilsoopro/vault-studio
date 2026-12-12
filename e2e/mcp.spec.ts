/**
 * e2e/mcp.spec.ts — phase 3 item 8, Settings > MCP in the browser.
 *
 *  - Add the "Your AWS account" preset with values: it is created disabled,
 *    its values show only as "set", and neither the page nor the API ever
 *    returns them. (The preset server is NEVER launched: no npx / uvx here.)
 *  - Add the repo's fixture stdio MCP server with a secret env value, Test it
 *    (connect + list tools), enable it, and prove the per-agent allow list:
 *    an agent without the server gets "not allowed", the same agent with the
 *    server in its MCP list runs the tool. Then remove it through the confirm.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, gotoApp, openSettings, openSettingsSection, closeSettings } from "./fixtures";

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "server", "mcp", "__fixtures__", "echo-server.mjs");
const PROFILE_SECRET = "e2e-profile-value-6621";
const ENV_SECRET = "e2e-fixture-token-3391";

test.describe("mcp manager", () => {
  test("add a preset: disabled, values never shown again", async ({ page, server, request }) => {
    await gotoApp(page, server);
    await openSettings(page);
    await openSettingsSection(page, "apps");
    await expect(page.getByTestId("mcp-section")).toBeVisible();
    await expect(page.getByTestId("mcp-cli-note")).toContainText("use their own MCP configuration");
    const preset = page.getByTestId("mcp-preset-aws-account");
    await expect(preset).toContainText("Apache-2.0");
    // Fix round F1 (n2): the launch line is version-pinned and the pinned version is shown.
    await expect(preset).toContainText("awslabs.aws-api-mcp-server@1.5.6");
    await expect(page.getByTestId("mcp-preset-version-aws-account")).toHaveText("version 1.5.6 (pinned)");

    await page.getByTestId("mcp-preset-add-aws-account").click();
    await page.getByTestId("mcp-preset-field-AWS_REGION").fill("eu-west-1");
    await page.getByTestId("mcp-preset-field-AWS_API_MCP_PROFILE_NAME").fill(PROFILE_SECRET);
    await page.getByTestId("mcp-preset-save-aws-account").click();

    const row = page.getByTestId("mcp-server-aws-account");
    await expect(row).toBeVisible();
    await expect(page.getByTestId("mcp-status-aws-account")).toHaveText("Off");
    await expect(page.getByTestId("mcp-enable-aws-account")).not.toBeChecked();
    await expect(page.getByTestId("mcp-keys-aws-account")).toContainText("AWS_API_MCP_PROFILE_NAME · set");
    await expect(page.getByTestId("mcp-keys-aws-account")).toContainText("READ_OPERATIONS_ONLY · set");

    // The value is nowhere: not in the page, not in any API response.
    expect(await page.content()).not.toContain(PROFILE_SECRET);
    const api = await request.get(`${server.baseURL}/api/mcp/servers`, { headers: { "x-vault-token": server.token } });
    expect(await api.text()).not.toContain(PROFILE_SECRET);
    // On disk it lives only in the 0600 secrets store, never in the server file.
    expect(fs.readFileSync(path.join(server.home, "mcp-servers.json"), "utf8")).not.toContain(PROFILE_SECRET);
    expect(fs.statSync(path.join(server.home, "secrets.json")).mode & 0o777).toBe(0o600);

    // Editing shows the stored key as "set" with an empty value field.
    await page.getByTestId("mcp-edit-aws-account").click();
    await expect(page.getByTestId("mcp-form")).toBeVisible();
    const keys = page.locator('[data-testid^="mcp-form-env-key-"]');
    await expect(keys).toHaveCount(4);
    const values = page.locator('[data-testid^="mcp-form-env-value-"]');
    for (let i = 0; i < 4; i++) await expect(values.nth(i)).toHaveValue("");
    expect(await page.content()).not.toContain(PROFILE_SECRET);
  });

  test("fixture stdio server: test, enable, allow-list enforced in chat, remove", async ({ page, server }) => {
    await gotoApp(page, server);
    await openSettings(page);
    await openSettingsSection(page, "apps");
    await page.getByTestId("mcp-add-open").click();
    await page.getByTestId("mcp-form-id").fill("echo");
    await page.getByTestId("mcp-form-name").fill("Echo fixture");
    await page.getByTestId("mcp-form-command").fill(process.execPath);
    await page.getByTestId("mcp-form-args").fill(fixture);
    await page.getByTestId("mcp-form-env-add").click();
    await page.getByTestId("mcp-form-env-key-0").fill("FIXTURE_TOKEN");
    await page.getByTestId("mcp-form-env-value-0").fill(ENV_SECRET);
    await page.getByTestId("mcp-form-save").click();

    await expect(page.getByTestId("mcp-server-echo")).toBeVisible();
    expect(await page.content()).not.toContain(ENV_SECRET);

    await page.getByTestId("mcp-test-echo").click();
    await expect(page.getByTestId("mcp-test-result-echo")).toContainText("OK");
    await expect(page.getByTestId("mcp-test-result-echo")).toContainText("echo, read_env");

    // S6: enabling offers the default agent (ticked by default). Untick it so
    // the allow list below is proven to be enforced.
    await expect(page.getByTestId("mcp-default-agent-echo")).toBeChecked();
    await page.getByTestId("mcp-default-agent-echo").uncheck();
    await page.getByTestId("mcp-enable-echo").check();
    await expect(page.getByTestId("mcp-status-echo")).toHaveText("Working");
    await expect(page.getByTestId("mcp-tools-echo")).toHaveText("2 tools");
    await expect(page.getByTestId("mcp-used-by-echo")).toContainText("Switched on but no agent uses it");
    await closeSettings(page);

    // The default agent has no MCP allow list: the call is blocked.
    await page.getByTestId("composer-input").fill('CALL:mcp__echo__echo:{"text":"from chat"}');
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("tool-result").last()).toContainText("not allowed");

    // Allow the server for that agent, then the same call runs (after approval).
    await openSettings(page);
    await openSettingsSection(page, "agents");
    await page.getByTestId("agent-load-general").click();
    await page.getByTestId("agent-mcp").fill("echo");
    await page.getByTestId("agent-save").click();
    await closeSettings(page);
    await page.getByTestId("composer-input").fill('CALL:mcp__echo__echo:{"text":"from chat"}');
    await page.getByTestId("send-button").click();
    await page.getByTestId("approval-card").last().getByTestId("approve").click();
    await expect(page.getByTestId("tool-result").last()).toContainText("echo: from chat");

    // Remove, through the confirm.
    await openSettings(page);
    await openSettingsSection(page, "apps");
    await page.getByTestId("mcp-remove-echo").click();
    await page.getByTestId("mcp-remove-confirm-echo-confirm").click();
    await expect(page.getByTestId("mcp-server-echo")).toHaveCount(0);
  });

  // Wave 9 merge: main's checklist flow over S6's import, which copies the
  // values into the secrets store (never into mcp-servers.json, never shown).
  test("import from Kiro: checklist, added switched off, values in the secrets store", async ({ page, server }) => {
    const KIRO_VALUE = "e2e-kiro-fixture-value-4417";
    await gotoApp(page, server);
    await openSettings(page);
    await openSettingsSection(page, "apps");
    await expect(page.getByTestId("mcp-guide")).toContainText("Pick a server");
    await expect(page.getByTestId("mcp-guide")).toContainText("Switch it on");
    // The raw form stays collapsed until asked for.
    await expect(page.getByTestId("mcp-form")).toHaveCount(0);

    await page.getByTestId("mcp-import-open").click();
    const tool = page.getByTestId("mcp-import-item-playwright-mcp");
    await expect(tool).toContainText("used by 2 agents · in your Kiro settings");
    await expect(tool).toContainText("web browser");
    await expect(tool).toContainText("secrets store: BROWSER_FIXTURE_TOKEN");
    await expect(page.getByTestId("mcp-import-item-my-tools")).toContainText("No description yet");
    await expect(page.getByTestId("mcp-import-item-my-tools")).toContainText("used by 1 agent");
    await expect(page.getByTestId("mcp-import-add")).toBeDisabled();
    await page.getByTestId("mcp-import-check-playwright-mcp").check();
    await page.getByTestId("mcp-import-check-my-tools").check();
    await page.getByTestId("mcp-import-add").click();
    await expect(page.getByTestId("mcp-import-results")).toContainText("Added 2 (switched off)");
    await expect(page.getByTestId("mcp-import-added-playwright-mcp")).toHaveText("Already added");
    await expect(page.getByTestId("mcp-import-check-playwright-mcp")).toBeDisabled();

    await expect(page.getByTestId("mcp-status-playwright-mcp")).toHaveText("Off");
    await expect(page.getByTestId("mcp-keys-playwright-mcp")).toContainText("BROWSER_FIXTURE_TOKEN · set");
    await expect(page.getByTestId("mcp-status-my-tools")).toHaveText("Off");
    await expect(page.getByTestId("mcp-enable-playwright-mcp")).not.toBeChecked();
    // Kiro's value is never shown, and only the secrets store holds it.
    expect(await page.content()).not.toContain(KIRO_VALUE);
    expect(fs.readFileSync(path.join(server.home, "mcp-servers.json"), "utf8")).not.toContain(KIRO_VALUE);
    expect(fs.readFileSync(path.join(server.home, "secrets.json"), "utf8")).toContain(KIRO_VALUE);

    // Edit shows the stored value as set; typing replaces it.
    await page.getByTestId("mcp-import-close").click();
    await page.getByTestId("mcp-edit-playwright-mcp").click();
    await expect(page.getByTestId("mcp-form-env-key-0")).toHaveValue("BROWSER_FIXTURE_TOKEN");
    await page.getByTestId("mcp-form-env-value-0").fill("typed-by-owner-8812");
    await page.getByTestId("mcp-form-save").click();
    await expect(page.getByTestId("mcp-status-playwright-mcp")).toHaveText("Off");
  });
});
