import { test, expect, gotoApp } from "./fixtures";
import { pickAgent } from "./pickers";

test.describe("panes, agents and palette", () => {
  test("split into 2 and 4 panes, each with its own composer", async ({ page, server }) => {
    await gotoApp(page, server);
    await expect(page.getByTestId("chat-pane")).toHaveCount(1);

    await page.getByTestId("layout-2").click();
    await expect(page.getByTestId("chat-pane")).toHaveCount(2);
    await expect(page.getByTestId("pane-grid")).toHaveAttribute("data-layout", "2");

    await page.getByTestId("layout-4").click();
    await expect(page.getByTestId("chat-pane")).toHaveCount(4);

    await page.getByTestId("layout-1").click();
    await expect(page.getByTestId("chat-pane")).toHaveCount(1);
  });

  test("switch the agent in the composer", async ({ page, server }) => {
    await gotoApp(page, server);
    const picker = page.getByTestId("agent-picker").first();
    await expect(picker).toBeVisible();
    await pickAgent(page, "reviewer");
    await expect(picker).toHaveAttribute("data-value", "reviewer");
    // Switching agent does not break sending.
    await page.getByTestId("composer-input").first().fill("hi");
    await page.getByTestId("send-button").first().click();
    await expect(page.getByTestId("assistant-message").first()).toContainText("echo: hi");
  });

  test("Ctrl+K opens the command palette and runs a command", async ({ page, server }) => {
    await gotoApp(page, server);
    await page.keyboard.press("Control+k");
    await expect(page.getByTestId("command-palette")).toBeVisible();
    await page.getByTestId("palette-input").fill("2 panes");
    await page.getByTestId("palette-cmd-split2").click();
    await expect(page.getByTestId("chat-pane")).toHaveCount(2);
  });
});
