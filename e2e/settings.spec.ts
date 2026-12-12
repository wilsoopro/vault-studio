import { test, expect, gotoApp, appUrl, openSettings, openSettingsSection, openSettingsTab, closeSettings } from "./fixtures";

test.describe("settings — editable providers", () => {
  test("edit a Bedrock provider's fields, save, and see them persist", async ({ page, server }) => {
    await gotoApp(page, server);
    await openSettings(page);
    await openSettingsTab(page, "tools", true);
    await expect(page.getByTestId("providers-section")).toBeVisible();

    // The Bedrock provider card exposes editable region/profile/roleArn/endpoint.
    const region = page.getByTestId("provider-bedrock-region");
    await expect(region).toBeVisible();
    await region.fill("eu-west-2");
    await page.getByTestId("provider-bedrock-profile").fill("my-sso-profile");
    await page.getByTestId("provider-bedrock-roleArn").fill("arn:aws:iam::ACCOUNT:role/vault");

    await page.getByTestId("settings-save").click();
    await expect(page.getByTestId("settings-save-result")).toContainText(/saved/i);

    // Reopen Settings: the editor re-seeds from the persisted config, proving
    // the values round-tripped to config.json and back.
    await closeSettings(page);
    await openSettings(page);
    await openSettingsTab(page, "tools", true);
    await expect(page.getByTestId("provider-bedrock-region")).toHaveValue("eu-west-2");
    await expect(page.getByTestId("provider-bedrock-profile")).toHaveValue("my-sso-profile");
  });

  test("Test connection reports OK for the reachable mock provider", async ({ page, server }) => {
    await gotoApp(page, server);
    await openSettings(page);
    await openSettingsTab(page, "tools", true);
    await page.getByTestId("provider-test-mock").click();
    // The result names what was proved (a model list) and what was not.
    await expect(page.getByTestId("provider-test-result-mock")).toContainText(/✓ Model list returned 2 models/);
  });

  test("an API key is masked: stored, never echoed back to the browser", async ({ page, server }) => {
    await gotoApp(page, server);
    await openSettings(page);
    await openSettingsTab(page, "tools", true);

    const keyField = page.getByTestId("provider-anthropic-apiKey");
    await expect(keyField).toHaveAttribute("type", "password");
    await keyField.fill("sk-e2e-secret-should-never-return");
    await page.getByTestId("settings-save").click();
    await expect(page.getByTestId("settings-save-result")).toContainText(/saved/i);

    // Reopen: the key field is EMPTY (the value is never sent back) and the card
    // indicates a key is stored. The raw secret must not appear anywhere in DOM.
    await closeSettings(page);
    await openSettings(page);
    await openSettingsTab(page, "tools", true);
    await expect(page.getByTestId("provider-anthropic-apiKey")).toHaveValue("");
    const html = await page.content();
    expect(html).not.toContain("sk-e2e-secret-should-never-return");
  });
});

test.describe("settings — first run with no provider", () => {
  // A fresh home whose config has NO providers: the app must start, show a
  // setup prompt, and the chat must explain instead of crashing.
  test("empty config shows a setup prompt and chat explains, no crash", async ({ page, server }) => {
    // Overwrite the data home's config to an empty-provider state and restart.
    const fs = await import("node:fs");
    const path = await import("node:path");
    fs.writeFileSync(
      path.join(server.home, "config.json"),
      JSON.stringify({ providers: {}, defaultProvider: "mock", workspaceRoots: [server.root] }),
    );
    const next = await server.restart();

    await page.goto(appUrl(next));
    await page.getByTestId("sidebar").waitFor({ state: "visible" });

    // The banner is shown and opens Connections (Phase B); Settings carries the setup prompt.
    await expect(page.getByTestId("setup-banner")).toBeVisible();
    await page.getByTestId("setup-open-settings").click();
    await expect(page.getByTestId("connections-view")).toBeVisible();
    await openSettings(page);
    await expect(page.getByTestId("setup-prompt")).toBeVisible();
    await closeSettings(page);

    // Sending a message explains the missing provider rather than crashing.
    await page.getByTestId("composer-input").fill("hello");
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("error-item").first()).toContainText(/no provider is configured/i);
  });

  test("with no Bedrock provider the sign-in card offers to add one", async ({ page, server }) => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    fs.writeFileSync(
      path.join(server.home, "config.json"),
      JSON.stringify({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [server.root] }),
    );
    const next = await server.restart();
    await page.goto(appUrl(next));
    await page.getByTestId("sidebar").waitFor({ state: "visible" });
    await openSettings(page);
    await expect(page.getByTestId("bedrock-card-heading")).toHaveText("Add AWS Bedrock");
    await expect(page.getByTestId("bedrock-card")).toContainText("AWS Bedrock (Claude, Nova, Llama on your AWS account)");
    await expect(page.getByTestId("provider-edit-bedrock")).toHaveCount(0);
  });
});

test.describe("settings — AWS Bedrock sign-in card", () => {
  const KEY = "e2e-bedrock-api-key-should-never-return";

  test("a pasted API key is saved privately, a failed test is one line, and the add row is under Advanced", async ({ page, server }) => {
    // Point Bedrock at a closed local port: the test fails at once and nothing leaves this computer.
    const fs = await import("node:fs");
    const path = await import("node:path");
    const file = path.join(server.home, "config.json");
    const cfg = JSON.parse(fs.readFileSync(file, "utf8")) as { providers: Record<string, Record<string, unknown>> };
    cfg.providers["bedrock"] = { type: "bedrock", region: "us-east-1", endpoint: "http://127.0.0.1:9" };
    fs.writeFileSync(file, JSON.stringify(cfg));
    const next = await server.restart();
    await page.goto(appUrl(next));
    await page.getByTestId("sidebar").waitFor({ state: "visible" });
    await openSettings(page);

    // The card sits above the provider list and edits the existing Bedrock provider (no "Add" heading).
    const card = page.getByTestId("bedrock-card");
    await expect(card).toBeVisible();
    await expect(page.getByTestId("bedrock-card-heading")).toHaveCount(0);
    await expect(page.getByTestId("bedrock-choice-signin")).toHaveAttribute("data-selected", "true");
    await expect(page.getByTestId("bedrock-region")).toHaveValue("us-east-1");

    // Choice C: paste a key, pick a region, test. The key is stored; the test fails with one line.
    await page.getByTestId("bedrock-choice-apikey").click();
    await page.getByTestId("bedrock-field-apiKey").fill(KEY);
    await page.getByTestId("bedrock-region").selectOption("eu-west-1");
    await page.getByTestId("bedrock-test").click();
    await expect(page.getByTestId("bedrock-test-fail")).toContainText("The test failed. Check your connection, then try again.", { timeout: 30_000 });
    await expect(page.getByTestId("bedrock-saved")).toBeVisible();
    await expect(page.getByTestId("bedrock-field-apiKey")).toHaveCount(0);

    // Reopen: still Saved, the region stuck, and the key is nowhere in the page or in config.json.
    await closeSettings(page);
    await openSettings(page);
    await expect(page.getByTestId("bedrock-saved")).toBeVisible();
    await expect(page.getByTestId("bedrock-region")).toHaveValue("eu-west-1");
    await openSettingsTab(page, "tools", true);
    await expect(page.getByTestId("provider-bedrock-region")).toHaveValue("eu-west-1");
    expect(await page.content()).not.toContain(KEY);
    expect(fs.readFileSync(file, "utf8")).not.toContain(KEY);
    expect(fs.readFileSync(path.join(server.home, "secrets.json"), "utf8")).toContain(KEY);

    // Remove: back to Sign in with AWS, and the key is gone from the private file.
    await page.getByTestId("bedrock-remove").click();
    await expect(page.getByTestId("bedrock-choice-signin")).toHaveAttribute("data-selected", "true");
    await expect(page.getByTestId("bedrock-saved")).toHaveCount(0);
    expect(fs.readFileSync(path.join(server.home, "secrets.json"), "utf8")).not.toContain(KEY);

    // The old add-provider row is still there, folded under Advanced.
    await expect(page.getByTestId("add-provider-name")).toBeHidden();
    await page.getByTestId("add-provider-advanced").locator("summary").click();
    await expect(page.getByTestId("add-provider-name")).toBeVisible();
    await expect(page.getByTestId("add-provider-type")).toBeVisible();
    await expect(page.getByTestId("add-provider")).toBeVisible();
  });
});

test.describe("settings — tabs, Basics and Advanced, one Save", () => {
  /** A config with only the demo provider, so nothing fills the form in by itself. */
  async function bootPlain(page: import("@playwright/test").Page, server: import("./fixtures").ServerHandle): Promise<void> {
    const fs = await import("node:fs");
    const path = await import("node:path");
    fs.writeFileSync(
      path.join(server.home, "config.json"),
      JSON.stringify({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", defaultModel: "mock-small", approvalDefault: "ask", workspaceRoots: [server.root] }),
    );
    const next = await server.restart();
    await page.goto(appUrl(next));
    await page.getByTestId("sidebar").waitFor({ state: "visible" });
  }

  test("the default screen fits 1280x800 without scrolling", async ({ page, server }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoApp(page, server);
    await openSettings(page);
    await expect(page.getByTestId("bedrock-card")).toBeVisible();
    await expect(page.getByTestId("settings-advanced-toggle-tools")).toBeInViewport();
    await expect(page.getByTestId("settings-save")).toBeInViewport();
    // Let the sections that load after opening settle, then measure the page's scroll area.
    await expect
      .poll(() => page.getByTestId("settings-page").evaluate((el) => el.scrollHeight - el.clientHeight), { timeout: 5_000 })
      .toBe(0);
    await page.waitForTimeout(1500);
    const over = await page.getByTestId("settings-page").evaluate((el) => ({ y: el.scrollHeight - el.clientHeight, x: el.scrollWidth - el.clientWidth }));
    expect(over).toEqual({ y: 0, x: 0 });
    expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBe(0);
  });

  test("four real tabs: one panel at a time, Basics open, Advanced closed", async ({ page, server }) => {
    await gotoApp(page, server);
    await openSettings(page);
    await expect(page.getByTestId("settings-index").getByRole("tab")).toHaveText(["Tools & connections", "Workspace", "Assistant", "Look & devices"]);
    await expect(page.getByTestId("settings-index-tools")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("settings-basics-tools")).toBeVisible();
    await expect(page.getByTestId("bedrock-card")).toBeVisible();
    // Advanced is folded: prices, provider cards, the CLI rows and the board are not on screen.
    await expect(page.getByTestId("settings-advanced-tools")).not.toHaveAttribute("open", "");
    for (const id of ["model-prices-section", "provider-edit-mock", "cli-tools-section", "tools-board", "add-provider-advanced"]) {
      await expect(page.getByTestId(id)).toBeHidden();
    }
    await openSettingsTab(page, "tools", true);
    for (const id of ["model-prices-section", "provider-edit-mock", "cli-tools-section", "tools-board", "import-prices-btn"]) {
      await expect(page.getByTestId(id)).toBeVisible();
    }

    // Another tab hides this one; each opens on its first section with Advanced closed.
    await openSettingsTab(page, "workspace");
    await expect(page.getByTestId("settings-group-tools")).toBeHidden();
    await expect(page.getByTestId("folders-settings")).toBeVisible();
    await expect(page.getByTestId("home-settings")).toBeHidden();
    await openSettingsSection(page, "notes");
    await expect(page.getByTestId("home-settings")).toBeVisible();
    await expect(page.getByTestId("folders-settings")).toBeHidden();
    await openSettingsTab(page, "assistant");
    await expect(page.getByTestId("approval-default")).toBeVisible();
    await expect(page.getByTestId("jarvis-settings")).toBeHidden();
    await openSettingsTab(page, "look");
    await expect(page.getByTestId("theme-picker")).toBeVisible();
  });

  test("section ticks come from real state", async ({ page, server }) => {
    await gotoApp(page, server);
    await openSettings(page);
    // The e2e home: custom folders and a finished setup; the demo provider and no app.
    await expect(page.getByTestId("settings-section-folders")).toHaveAttribute("data-done", "true");
    await expect(page.getByTestId("settings-section-safety")).toHaveAttribute("data-done", "true");
    await expect(page.getByTestId("settings-section-appearance")).toHaveAttribute("data-done", "true");
    await expect(page.getByTestId("settings-section-ai")).toHaveAttribute("data-done", "false");
    await expect(page.getByTestId("settings-section-apps")).toHaveAttribute("data-done", "false");
  });

  test("Save is off until something changes, says Saved for two seconds, and one Save sends two tabs", async ({ page, server }) => {
    await bootPlain(page, server);
    await openSettings(page);
    const save = page.getByTestId("settings-save");
    await expect(save).toBeInViewport();
    await expect(save).toBeDisabled();
    await expect(page.getByTestId("settings-save")).toHaveCount(1);

    // A change on Tools & connections, then one on Assistant: the same Save stays in view.
    await page.getByTestId("default-model").fill("mock-large");
    await expect(save).toBeEnabled();
    await expect(page.getByTestId("settings-save-result")).toHaveText("You have unsaved changes.");
    await openSettingsTab(page, "assistant");
    await page.getByTestId("approval-default").selectOption("trust-reads");
    await expect(save).toBeInViewport();
    await save.click();
    await expect(page.getByTestId("settings-save-result")).toHaveText("Saved");
    await expect(save).toBeDisabled();
    await expect(page.getByTestId("settings-save-result")).toHaveText("", { timeout: 4_000 });

    const fs = await import("node:fs");
    const path = await import("node:path");
    const cfg = JSON.parse(fs.readFileSync(path.join(server.home, "config.json"), "utf8")) as { defaultModel: string; approvalDefault: string };
    expect(cfg).toMatchObject({ defaultModel: "mock-large", approvalDefault: "trust-reads" });

    // Putting a field back to its saved value is not a change.
    await page.getByTestId("approval-default").selectOption("ask");
    await expect(save).toBeEnabled();
    await page.getByTestId("approval-default").selectOption("trust-reads");
    await expect(save).toBeDisabled();
  });

  test("leaving with unsaved changes asks first", async ({ page, server }) => {
    await bootPlain(page, server);
    await openSettings(page);
    await page.getByTestId("default-model").fill("mock-large");
    await expect(page.getByTestId("settings-save")).toBeEnabled();

    // Stay: the page and the edit are kept.
    page.once("dialog", (d) => {
      expect(d.message()).toBe("You have unsaved settings. Leave without saving?");
      void d.dismiss();
    });
    await page.getByTestId("view-chat").click();
    await expect(page.getByTestId("settings-page")).toBeVisible();
    await expect(page.getByTestId("default-model")).toHaveValue("mock-large");

    // Leave: the view changes and the edit is dropped.
    page.once("dialog", (d) => void d.accept());
    await page.getByTestId("view-chat").click();
    await expect(page.getByTestId("chat-view")).toBeVisible();
    await openSettings(page);
    await expect(page.getByTestId("default-model")).toHaveValue("mock-small");
    await expect(page.getByTestId("settings-save")).toBeDisabled();
  });

  test("moving inside Settings with unsaved changes never asks, and keeps the edit", async ({ page, server }) => {
    await bootPlain(page, server);
    await openSettings(page);
    const asked: string[] = [];
    page.on("dialog", (d) => {
      asked.push(d.message());
      void d.dismiss();
    });
    await page.getByTestId("default-model").fill("mock-large");
    // A board shortcut jumps to another section of Settings (it sets a focus target).
    await openSettingsTab(page, "tools", true);
    await page.getByTestId("tool-extra-mcp").click();
    await expect(page.getByTestId("mcp-import-panel")).toBeVisible();
    await openSettingsTab(page, "look");
    await openSettingsSection(page, "ai");
    await expect(page.getByTestId("default-model")).toHaveValue("mock-large");
    await expect(page.getByTestId("settings-save")).toBeEnabled();
    expect(asked).toEqual([]);
  });
});

test.describe("settings at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("no tab scrolls sideways, and Save stays on screen", async ({ page, server }) => {
    await page.goto(appUrl(server, "intro=skip&view=settings"));
    await expect(page.getByTestId("settings-page")).toBeVisible();
    for (const tab of ["tools", "workspace", "assistant", "look"] as const) {
      await openSettingsTab(page, tab, true);
      const over = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="settings-page"]')!;
        return Math.max(el.scrollWidth - el.clientWidth, document.documentElement.scrollWidth - document.documentElement.clientWidth);
      });
      expect(over, `${tab} scrolls sideways`).toBeLessThanOrEqual(0);
      await expect(page.getByTestId("settings-save")).toBeInViewport();
    }
  });
});
