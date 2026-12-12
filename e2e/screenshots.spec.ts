import { test, gotoApp, openSettings, openSettingsSection, closeSettings, openWorkView } from "./fixtures";
import { makeRepo, registerProject, startBuild } from "./builds-helpers";
import { startYolo } from "./pickers";
import path from "node:path";
import { fileURLToPath } from "node:url";

const shotsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "docs", "screenshots");
const shot = (name: string) => path.join(shotsDir, name);

test.describe("docs screenshots", () => {
  test("capture the documented screens", async ({ page, server, request }) => {
    await gotoApp(page, server);

    // 1. Chat: a completed send/stream turn.
    await page.getByTestId("composer-input").fill("Give me a hand with my project.");
    await page.getByTestId("send-button").click();
    await page.getByTestId("assistant-message").waitFor();
    await page.screenshot({ path: shot("chat.png"), fullPage: false });

    // 2. Approval card (and tool card) in 'ask' mode.
    await page.getByTestId("composer-input").fill('CALL:todo:{"action":"add","text":"review the PR"}');
    await page.getByTestId("send-button").click();
    await page.getByTestId("approval-card").waitFor();
    await page.screenshot({ path: shot("approval-card.png"), fullPage: false });
    await page.getByTestId("approval-card").getByTestId("approve").click();
    await page.getByTestId("tool-result").waitFor();

    // 3. YOLO banner.
    await startYolo(page, 30);
    await page.getByTestId("yolo-banner").waitFor();
    await page.screenshot({ path: shot("yolo-banner.png"), fullPage: false });
    await page.getByTestId("yolo-stop").click();

    // 4. Optimiser diff modal.
    await page.getByTestId("composer-input").fill("write tests OPTIMIZE_FIXTURE");
    await page.getByTestId("optimize-button").click();
    await page.getByTestId("optimize-modal").waitFor();
    await page.screenshot({ path: shot("optimizer-diff.png"), fullPage: false });
    await page.getByTestId("optimize-keep").click();

    // 5. Split panes (4-up).
    await page.getByTestId("layout-4").click();
    await page.getByTestId("chat-pane").nth(3).waitFor();
    await page.screenshot({ path: shot("split-panes.png"), fullPage: false });
    await page.getByTestId("layout-1").click();

    // 6. Settings / providers.
    await openSettings(page);
    await page.getByTestId("providers-section").waitFor();
    await page.screenshot({ path: shot("settings-providers.png"), fullPage: false });

    // 7. Agent editor (load a built-in into the editor first).
    await openSettingsSection(page, "agents");
    await page.getByTestId("agent-load-coder").click();
    await page.getByTestId("agent-editor").scrollIntoViewIfNeeded();
    await page.screenshot({ path: shot("agent-editor.png"), fullPage: false });

    // 8. Settings > MCP: the "Connect an app" cards, with one card asking for
    // its values (nothing is created or launched here: Connect is not pressed twice).
    await openSettingsSection(page, "apps");
    await page.getByTestId("mcp-apps").waitFor();
    await page.getByTestId("mcp-preset-aws-account-connect").click();
    await page.getByTestId("mcp-preset-aws-account").getByTestId("mcp-preset-field-AWS_REGION").fill("eu-west-1");
    await page.getByTestId("mcp-section").scrollIntoViewIfNeeded();
    await page.screenshot({ path: shot("settings-mcp.png"), fullPage: false });
    await closeSettings(page);

    // 9. Command Centre and 10. CI Engine, with a build run on the offline fake engine.
    await registerProject(request, server, makeRepo(server.root, "shots-repo"), "shots");
    const buildId = await startBuild(request, server, "Add a hello file", "shots");
    await openWorkView(page, "command-centre");
    await page.locator(`[data-testid="cc-build-row"][data-build-id="${buildId}"] [data-status="ready"]`).waitFor({ timeout: 20_000 });
    await page.screenshot({ path: shot("command-centre.png"), fullPage: false });

    await page.locator(`[data-testid="cc-build-row"][data-build-id="${buildId}"] button`).click();
    await page.getByTestId("ci-diff").waitFor();
    await page.screenshot({ path: shot("ci-engine.png"), fullPage: false });
  });
});
