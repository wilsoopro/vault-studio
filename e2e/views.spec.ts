/**
 * e2e/views.spec.ts — the top-level view switch (Home | Chat | Command Centre
 * | Builds | Panels | … | CI Engine | Userscripts | Insights). Proves the header switch, the keyboard shortcuts and the command
 * palette entries all move between views, that overlays still open on top of
 * any view, and that chat keeps working (and keeps its transcript) after a
 * round trip through the other views.
 */
import { test, expect, gotoApp, openView, openOverlay } from "./fixtures";

test.describe("view shell", () => {
  test("header switch moves between views and chat still works afterwards", async ({ page, server }) => {
    await gotoApp(page, server);
    // gotoApp opens the chat view (?view=chat); Home is the landing view, see home.spec.ts.
    // Wave 7: the views are nav links now; the current one is aria-current="page".
    await expect(page.getByTestId("view-chat")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("chat-view")).toBeVisible();

    await page.getByTestId("composer-input").fill("before switching");
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("assistant-message")).toContainText("echo: before switching");

    await openView(page, "command-centre");
    await expect(page.getByTestId("command-centre-view")).toBeVisible();
    await expect(page.getByTestId("chat-view")).toBeHidden();
    await expect(page.getByTestId("view-command-centre")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("view-chat")).not.toHaveAttribute("aria-current", "page");

    await openView(page, "builds");
    await expect(page.getByTestId("builds-view")).toBeVisible();
    await expect(page.getByTestId("command-centre-view")).toBeHidden();

    // Wave 3: "CI Engine" is capture + mining now, a different view.
    await openView(page, "ci-engine");
    await expect(page.getByTestId("ci-engine-view")).toBeVisible();
    await expect(page.getByTestId("builds-view")).toHaveCount(0);

    // Existing overlays still open on top of a non-chat view.
    await openOverlay(page, "usage");
    await expect(page.getByTestId("usage-page")).toBeVisible();
    await page.getByTestId("usage-close").click();
    await expect(page.getByTestId("usage-page")).toBeHidden();

    await page.getByTestId("view-chat").click();
    await expect(page.getByTestId("chat-view")).toBeVisible();
    // The earlier transcript survived the round trip (chat stays mounted).
    await expect(page.getByTestId("assistant-message").first()).toContainText("echo: before switching");

    await page.getByTestId("composer-input").fill("after switching");
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("assistant-message").last()).toContainText("echo: after switching");
  });

  test("Alt+1..9 and Alt+0 keyboard shortcuts switch views", async ({ page, server }) => {
    await gotoApp(page, server);
    await page.keyboard.press("Alt+3");
    await expect(page.getByTestId("command-centre-view")).toBeVisible();
    await page.keyboard.press("Alt+4");
    await expect(page.getByTestId("builds-view")).toBeVisible();
    await page.keyboard.press("Alt+5");
    await expect(page.getByTestId("panels-view")).toBeVisible();
    await page.keyboard.press("Alt+8");
    await expect(page.getByTestId("ci-engine-view")).toBeVisible();
    await page.keyboard.press("Alt+9");
    await expect(page.getByTestId("userscripts-view")).toBeVisible();
    await page.keyboard.press("Alt+0");
    await expect(page.getByTestId("insights-view")).toBeVisible();
    await page.keyboard.press("Alt+1");
    await expect(page.getByTestId("home-view")).toBeVisible();
    await page.keyboard.press("Alt+2");
    await expect(page.getByTestId("chat-view")).toBeVisible();
  });

  test("command palette has an entry for each view", async ({ page, server }) => {
    await gotoApp(page, server);
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill("ci engine");
    await page.getByTestId("palette-cmd-view-ci-engine").click();
    await expect(page.getByTestId("ci-engine-view")).toBeVisible();

    await page.keyboard.press("Control+k");
    // The page is called "Projects" now; its id (and so the entry's id) is still `builds`.
    await page.getByTestId("palette-input").fill("projects");
    await page.getByTestId("palette-cmd-view-builds").click();
    await expect(page.getByTestId("builds-view")).toBeVisible();

    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill("command centre");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("command-centre-view")).toBeVisible();

    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-cmd-view-chat").click();
    await expect(page.getByTestId("chat-view")).toBeVisible();

    // Wave 4: Pipeline is the eleventh view (no Alt shortcut), reachable from the palette.
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill("pipeline");
    await page.getByTestId("palette-cmd-view-pipeline").click();
    await expect(page.getByTestId("pipeline-view")).toBeVisible();
  });
});
