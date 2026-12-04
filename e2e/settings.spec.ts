import { test, expect, gotoApp, appUrl, openSettings, closeSettings } from "./fixtures";

test.describe("settings — editable providers", () => {
  test("edit a Bedrock provider's fields, save, and see them persist", async ({ page, server }) => {
    await gotoApp(page, server);
    await openSettings(page);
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
    await expect(page.getByTestId("provider-bedrock-region")).toHaveValue("eu-west-2");
    await expect(page.getByTestId("provider-bedrock-profile")).toHaveValue("my-sso-profile");
  });

  test("Test connection reports OK for the reachable mock provider", async ({ page, server }) => {
    await gotoApp(page, server);
    await openSettings(page);
    await page.getByTestId("provider-test-mock").click();
    // The result names what was proved (a model list) and what was not.
    await expect(page.getByTestId("provider-test-result-mock")).toContainText(/✓ Model list returned 2 models/);
  });

  test("an API key is masked: stored, never echoed back to the browser", async ({ page, server }) => {
    await gotoApp(page, server);
    await openSettings(page);

    const keyField = page.getByTestId("provider-anthropic-apiKey");
    await expect(keyField).toHaveAttribute("type", "password");
    await keyField.fill("sk-e2e-secret-should-never-return");
    await page.getByTestId("settings-save").click();
    await expect(page.getByTestId("settings-save-result")).toContainText(/saved/i);

    // Reopen: the key field is EMPTY (the value is never sent back) and the card
    // indicates a key is stored. The raw secret must not appear anywhere in DOM.
    await closeSettings(page);
    await openSettings(page);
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
});
