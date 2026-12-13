/**
 * e2e/mcp.spec.ts — phase 3 item 8, Settings > MCP in the browser.
 *
 *  - Add the "Your AWS account" preset with values: it is created disabled,
 *    its values show only as "set", and neither the page nor the API ever
 *    returns them. (The preset server is NEVER launched: no npx / uvx here.)
 *  - Setup brief item 2: "Connect an app" cards (tested first, switched on
 *    only if the test passes; a failure leaves the server off), the import
 *    line (Yes / Pick), the search over "More apps", and a 390 px width check.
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
    // Setup brief item 2: the agent-CLI note is out of the first view, under Advanced.
    await expect(page.getByTestId("mcp-cli-note")).toBeHidden();
    await page.getByTestId("mcp-advanced").locator("summary").click();
    await expect(page.getByTestId("mcp-cli-note")).toContainText("use their own app settings");
    const preset = page.getByTestId("mcp-preset-aws-account");
    // The card's first view is its name, one help line and Connect; the rest is under Details.
    await expect(preset).toContainText("Run AWS commands on your account.");
    await expect(page.getByTestId("mcp-preset-version-aws-account")).toBeHidden();
    await page.getByTestId("mcp-preset-aws-account-details").locator("summary").click();
    await expect(preset).toContainText("Apache-2.0");
    // Fix round F1 (n2): the launch line is version-pinned and the pinned version is shown.
    await expect(preset).toContainText("awslabs.aws-api-mcp-server@1.5.6");
    await expect(page.getByTestId("mcp-preset-version-aws-account")).toHaveText("version 1.5.6 (pinned)");

    // Connect asks only for the two values this preset must have.
    await page.getByTestId("mcp-preset-aws-account-connect").click();
    await expect(preset.locator('[data-testid^="mcp-preset-field-"]')).toHaveCount(2);
    await expect(page.getByTestId("mcp-preset-aws-account-submit")).toBeDisabled();
    await preset.getByRole("button", { name: "Cancel" }).click();

    // Created through the API, exactly as Connect's first step does, so the
    // preset server is never launched here (Connect would go on to test it).
    const made = await request.post(`${server.baseURL}/api/mcp/presets/aws-account`, {
      headers: { "x-vault-token": server.token },
      data: { env: { AWS_REGION: "eu-west-1", AWS_API_MCP_PROFILE_NAME: PROFILE_SECRET } },
    });
    expect(made.status()).toBe(201);
    expect(await made.text()).not.toContain(PROFILE_SECRET);
    await gotoApp(page, server);
    await openSettings(page);
    await openSettingsSection(page, "apps");

    const row = page.getByTestId("mcp-server-aws-account");
    await expect(row).toBeVisible();
    await expect(page.getByTestId("mcp-status-aws-account")).toHaveText("Off");
    await expect(page.getByTestId("mcp-enable-aws-account")).not.toBeChecked();
    await page.getByTestId("mcp-details-aws-account").locator("summary").click();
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
    // The raw form sits under Advanced.
    await page.getByTestId("mcp-advanced").locator("summary").click();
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

    // The row's first view is its name, state and On/Off switch; Test, Edit and Remove are under Details.
    await expect(page.getByTestId("mcp-test-echo")).toBeHidden();
    await page.getByTestId("mcp-details-echo").locator("summary").click();
    await page.getByTestId("mcp-test-echo").click();
    await expect(page.getByTestId("mcp-test-result-echo")).toContainText("✓ Working");
    await expect(page.getByTestId("mcp-test-result-echo")).toContainText("echo, read_env");

    // S6: enabling offers the default agent (ticked by default). Untick it so
    // the allow list below is proven to be enforced.
    await expect(page.getByTestId("mcp-default-agent-echo")).toBeChecked();
    await page.getByTestId("mcp-default-agent-echo").uncheck();
    await page.getByTestId("mcp-enable-echo").check();
    await expect(page.getByTestId("mcp-status-echo")).toHaveText("Working");
    await expect(page.getByTestId("mcp-tools-echo")).toHaveText("2 tools");
    await expect(page.getByTestId("mcp-used-by-echo")).toContainText("On, but no agent may use it yet");
    await closeSettings(page);

    // The default agent has no MCP allow list: the call is blocked.
    await page.getByTestId("composer-input").fill('CALL:mcp__echo__echo:{"text":"from chat"}');
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("tool-result").last()).toContainText("not allowed");

    // Allow the server for that agent, then the same call runs (after approval).
    await openSettings(page);
    await openSettingsSection(page, "agents");
    await page.getByTestId("agent-load-general").click();
    // Picked, not typed: Choose... lists the user's apps, and the typed box under the fold follows.
    // The default agent has its own tool list, shown as ticks with plain names.
    await expect(page.getByTestId("agent-tools-mode-choose")).toBeChecked();
    await expect(page.getByTestId("agent-tool-read")).toBeChecked();
    await expect(page.getByTestId("agent-tool-run")).not.toBeChecked();
    await expect(page.getByTestId("agent-tools")).toBeHidden();
    await expect(page.getByTestId("agent-apps-mode-none")).toBeChecked();
    await page.getByTestId("agent-apps-mode-choose").check();
    await page.getByTestId("agent-app-echo").check();
    await expect(page.getByTestId("agent-mcp")).toHaveValue("echo");
    // The agent editor is saved by the one sticky Save.
    await page.getByTestId("settings-save").click();
    await expect(page.getByTestId("settings-save-result")).toHaveText("✓ Saved");
    // The stored lists keep their format: the app's id, and the tool ids exactly as they were.
    const stored = (await (await fetch(`${server.baseURL}/api/agents`, { headers: { "x-vault-token": server.token } })).json()) as { agents: { name: string; tools?: string[]; mcpServers?: string[] }[] };
    const general = stored.agents.find((a) => a.name === "general");
    expect(general?.mcpServers).toEqual(["echo"]);
    expect(general?.tools).toEqual(["read_file", "list_dir", "glob", "grep", "web_fetch", "todo", "memory"]);
    await closeSettings(page);
    await page.getByTestId("composer-input").fill('CALL:mcp__echo__echo:{"text":"from chat"}');
    await page.getByTestId("send-button").click();
    await page.getByTestId("approval-card").last().getByTestId("approve").click();
    await expect(page.getByTestId("tool-result").last()).toContainText("echo: from chat");

    // Remove, through the confirm.
    await openSettings(page);
    await openSettingsSection(page, "apps");
    await page.getByTestId("mcp-details-echo").locator("summary").click();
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
    // The three-step guide is out of the first view (under Advanced).
    await expect(page.getByTestId("mcp-guide")).toBeHidden();
    await expect(page.getByTestId("mcp-guide")).toContainText("Pick an app");
    await expect(page.getByTestId("mcp-guide")).toContainText("Switch it on");
    // The raw form stays collapsed until asked for.
    await expect(page.getByTestId("mcp-form")).toHaveCount(0);

    // The scan on open says what it found; Pick opens the checklist.
    await expect(page.getByTestId("mcp-import-line-text")).toContainText(/Found \d+ apps? already set up in Kiro\. Add (it|them) here\?/);
    await page.getByTestId("mcp-import-open").click();
    const tool = page.getByTestId("mcp-import-item-playwright-mcp");
    await expect(tool).toContainText("used by 2 agents · in your Kiro settings");
    await expect(tool).toContainText("web browser");
    await expect(tool).toContainText("a private file on this computer: BROWSER_FIXTURE_TOKEN");
    await expect(page.getByTestId("mcp-import-item-my-tools")).toContainText("No description yet");
    await expect(page.getByTestId("mcp-import-item-my-tools")).toContainText("used by 1 agent");
    await expect(page.getByTestId("mcp-import-add")).toBeDisabled();
    await page.getByTestId("mcp-import-check-playwright-mcp").check();
    await page.getByTestId("mcp-import-check-my-tools").check();
    await page.getByTestId("mcp-import-add").click();
    await expect(page.getByTestId("mcp-import-results")).toContainText("✓ Added 2, switched off.");
    await expect(page.getByTestId("mcp-import-added-playwright-mcp")).toHaveText("Already added");
    await expect(page.getByTestId("mcp-import-check-playwright-mcp")).toBeDisabled();

    await expect(page.getByTestId("mcp-status-playwright-mcp")).toHaveText("Off");
    await page.getByTestId("mcp-details-playwright-mcp").locator("summary").click();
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

  // Setup brief item 2. The two cards come from a local preset pack that
  // launches this repo's fixture server (and a script that does not exist), so
  // Connect's test really runs and no npx / uvx package is ever started.
  test("connect an app: tested first, switched on only if the test passes", async ({ page, server }) => {
    const pack = {
      presets: [
        { id: "echo-app", name: "Echo app", description: "A fixture app for this test.", transport: "stdio", command: process.execPath, args: [fixture], env: [{ key: "FIXTURE_TOKEN", label: "Fixture token", required: true }] },
        { id: "broken-app", name: "Broken app", description: "Never starts.", transport: "stdio", command: process.execPath, args: [`${fixture}.missing`] },
      ],
    };
    fs.writeFileSync(path.join(server.home, "mcp-presets.local.json"), JSON.stringify(pack));
    await gotoApp(page, server);
    await openSettings(page);
    await openSettingsSection(page, "apps");

    // The six app cards, in order, as a list. Browser has no preset yet.
    const apps = page.getByTestId("mcp-apps").locator(":scope > li");
    await expect(apps).toHaveCount(6);
    await expect(apps.locator("strong")).toHaveText(["Gmail", "Google Drive", "Calendar", "Outlook", "Slack", "Browser"]);
    await expect(page.getByTestId("mcp-app-browser-connect")).toBeDisabled();
    await expect(page.getByTestId("mcp-app-browser-connect")).toHaveText("Coming soon");
    await expect(page.getByTestId("mcp-servers-empty")).toBeVisible();

    // Pass: Connect asks for the one value, tests, then switches it on.
    await page.getByTestId("mcp-preset-echo-app-connect").click();
    await expect(page.getByTestId("mcp-preset-echo-app-submit")).toBeDisabled();
    await page.getByTestId("mcp-preset-echo-app").getByTestId("mcp-preset-field-FIXTURE_TOKEN").fill(ENV_SECRET);
    await page.getByTestId("mcp-preset-echo-app-submit").click();
    await expect(page.getByTestId("mcp-preset-echo-app-ok")).toHaveText("✓ Connected");
    await expect(page.getByTestId("mcp-preset-echo-app-connect")).toHaveCount(0);
    await expect(page.getByTestId("mcp-status-echo-app")).toHaveText("Working");
    await expect(page.getByTestId("mcp-enable-echo-app")).toBeChecked();
    expect(await page.content()).not.toContain(ENV_SECRET);
    expect(fs.readFileSync(path.join(server.home, "mcp-servers.json"), "utf8")).not.toContain(ENV_SECRET);

    // Fail: one red line and one fix; the server is added but left switched off.
    await page.getByTestId("mcp-preset-broken-app-connect").click();
    await expect(page.getByTestId("mcp-preset-broken-app-error")).toContainText("Could not connect:");
    await expect(page.getByTestId("mcp-preset-broken-app-fix")).toContainText("then press Connect again.");
    await expect(page.getByTestId("mcp-preset-broken-app-ok")).toHaveCount(0);
    await expect(page.getByTestId("mcp-status-broken-app")).toHaveText("Off");
    await expect(page.getByTestId("mcp-enable-broken-app")).not.toBeChecked();

    // The row's own On switch runs the same test first: a broken server stays off, with one red line and one fix.
    await page.getByTestId("mcp-enable-broken-app").click();
    await expect(page.getByTestId("mcp-on-error-broken-app")).toContainText("Could not switch on:");
    await expect(page.getByTestId("mcp-on-fix-broken-app")).toContainText("then switch it on again.");
    await expect(page.getByTestId("mcp-enable-broken-app")).not.toBeChecked();
    await expect(page.getByTestId("mcp-status-broken-app")).toHaveText("Off");
    const saved = JSON.parse(fs.readFileSync(path.join(server.home, "mcp-servers.json"), "utf8")) as { servers?: { id: string; enabled: boolean }[] } | { id: string; enabled: boolean }[];
    const list = Array.isArray(saved) ? saved : (saved.servers ?? []);
    expect(list.find((s) => s.id === "broken-app")?.enabled).toBe(false);
    expect(list.find((s) => s.id === "echo-app")?.enabled).toBe(true);

    // The On/Off switch is the whole exclude control.
    await page.getByTestId("mcp-enable-echo-app").uncheck();
    await expect(page.getByTestId("mcp-status-echo-app")).toHaveText("Off");
    await expect(page.getByTestId("mcp-preset-echo-app-connect")).toBeVisible();
  });

  test("import line: Yes adds everything found, switched off; On tests first; a same-program card only points to Your apps", async ({ page, server }) => {
    // A preset that launches the same bare program as the tool Kiro has set up.
    const pack = {
      presets: [{ id: "browser-tool", name: "Browser tool", description: "A fixture preset for this test.", transport: "stdio", command: "playwright-mcp", args: [], env: [{ key: "BROWSER_KEY", label: "Browser key", required: true }] }],
    };
    fs.writeFileSync(path.join(server.home, "mcp-presets.local.json"), JSON.stringify(pack));
    await gotoApp(page, server);
    await openSettings(page);
    await openSettingsSection(page, "apps");
    // Before the import the card offers Connect like any other.
    await expect(page.getByTestId("mcp-preset-browser-tool-connect")).toBeVisible();
    await expect(page.getByTestId("mcp-import-line-text")).toContainText(/Add (it|them) here\?/);
    await page.getByTestId("mcp-import-yes").click();
    await expect(page.getByTestId("mcp-import-line-done")).toContainText(/Added \d+, switched off/);
    await expect(page.getByTestId("mcp-import-line-text")).toContainText("No new apps found.");
    await expect(page.getByTestId("mcp-import-yes")).toHaveCount(0);
    await expect(page.getByTestId("mcp-import-rescan")).toBeVisible();
    await expect(page.getByTestId("mcp-status-playwright-mcp")).toHaveText("Off");
    await expect(page.getByTestId("mcp-enable-playwright-mcp")).not.toBeChecked();

    // The imported server launches the same program, with Kiro's own command line. The card
    // never connects it or asks for a key to write into it: it points to Your apps.
    await expect(page.getByTestId("mcp-preset-browser-tool-already")).toHaveText("Already added, see Your apps");
    await expect(page.getByTestId("mcp-preset-browser-tool-connect")).toHaveCount(0);
    await expect(page.getByTestId("mcp-preset-browser-tool").getByTestId("mcp-preset-field-BROWSER_KEY")).toHaveCount(0);

    // Switching an imported tool On runs the test first. Its program is not on this machine:
    // it stays off, with one red line and one fix.
    await page.getByTestId("mcp-enable-playwright-mcp").click();
    await expect(page.getByTestId("mcp-on-error-playwright-mcp")).toContainText("Could not switch on:");
    await expect(page.getByTestId("mcp-on-fix-playwright-mcp")).toContainText("then switch it on again.");
    await expect(page.getByTestId("mcp-enable-playwright-mcp")).not.toBeChecked();
    const saved = JSON.parse(fs.readFileSync(path.join(server.home, "mcp-servers.json"), "utf8")) as { servers?: { id: string; enabled: boolean }[] } | { id: string; enabled: boolean }[];
    const list = Array.isArray(saved) ? saved : (saved.servers ?? []);
    expect(list.find((s) => s.id === "playwright-mcp")?.enabled).toBe(false);
  });

  test("search filters the app list, and the section fits a phone", async ({ page, server }) => {
    await gotoApp(page, server);
    await openSettings(page);
    await openSettingsSection(page, "apps");
    // Phone width from here on (gotoApp waits for the desktop sidebar).
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("mcp-preset-github")).toBeVisible();
    await page.getByTestId("mcp-preset-search").fill("slack");
    await expect(page.getByTestId("mcp-preset-slack")).toBeVisible();
    await expect(page.getByTestId("mcp-preset-github")).toHaveCount(0);
    await page.getByTestId("mcp-preset-search").fill("no-such-app");
    await expect(page.getByTestId("mcp-preset-none")).toHaveText("No apps match.");
    await page.getByTestId("mcp-preset-search").fill("");
    await expect(page.getByTestId("mcp-preset-github")).toBeVisible();

    // 390 px wide: no sideways scroll, with a Details fold open (the long launch line wraps).
    await page.getByTestId("mcp-app-gmail-details").locator("summary").click();
    const over = await page.evaluate(() => {
      const section = document.querySelector('[data-testid="mcp-section"]')!;
      return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, section: section.scrollWidth - section.clientWidth };
    });
    expect(over.page).toBeLessThanOrEqual(0);
    expect(over.section).toBeLessThanOrEqual(0);
  });
});
