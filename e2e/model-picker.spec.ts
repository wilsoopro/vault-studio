/**
 * e2e/model-picker.spec.ts — the composer's Agent, Model and Approval chips
 * (model picker design 2026-12-11). The e2e config has mock (default, two
 * models) plus bedrock and anthropic with no credentials, so their lists fail
 * here exactly as a signed-out or misconfigured provider fails for a user.
 */
import { test, expect, gotoApp, appUrl } from "./fixtures";
import { openTimedRow, pickModel } from "./pickers";

test.describe("model picker", () => {
  test("one chip for provider and model: search, rail states, pick, keys", async ({ page, server }) => {
    await gotoApp(page, server);
    const chip = page.getByTestId("model-picker");
    await expect(chip).toHaveAttribute("data-provider", "mock");
    await expect(chip).toHaveAttribute("data-model", "mock-small");
    await expect(chip).toContainText("Demo model");

    await chip.click();
    const panel = page.getByTestId("model-picker-panel");
    await expect(panel).toBeVisible();
    await expect(page.getByTestId("model-picker-search")).toBeFocused();
    // The rail says how each provider's list was read.
    await expect(page.getByTestId("model-provider-mock")).toContainText("2 models, ready");
    await expect(page.getByTestId("model-provider-bedrock")).toContainText("Could not load models");
    await expect(page.getByTestId("model-provider-anthropic")).toContainText("Could not load models");
    await expect(page.getByTestId("model-option-mock-mock-small")).toHaveAttribute("aria-current", "true");

    // A click picks and closes; the cursor goes back to the message box.
    await page.getByTestId("model-option-mock-mock-large").click();
    await expect(panel).toHaveCount(0);
    await expect(chip).toHaveAttribute("data-model", "mock-large");
    await expect(page.getByTestId("composer-input")).toBeFocused();

    // Ctrl+/ from the box, words in the search, Enter on the one match.
    await page.keyboard.press("Control+/");
    await expect(panel).toBeVisible();
    await page.getByTestId("model-picker-search").fill("mock sm");
    await expect(page.getByTestId("model-option-mock-mock-small")).toBeVisible();
    await expect(page.getByTestId("model-option-mock-mock-large")).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(panel).toHaveCount(0);
    await expect(chip).toHaveAttribute("data-model", "mock-small");

    // Escape closes without picking and returns the cursor to the box.
    await chip.click();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(chip).toHaveAttribute("data-model", "mock-small");
    await expect(page.getByTestId("composer-input")).toBeFocused();

    // A second press on the open chip closes it.
    await chip.click();
    await expect(panel).toBeVisible();
    await chip.click();
    await expect(panel).toHaveCount(0);

    // A press outside closes it too, and one press on the chip opens it again.
    await chip.click();
    await expect(panel).toBeVisible();
    await page.getByTestId("chat-pane").click({ position: { x: 12, y: 12 } });
    await expect(panel).toHaveCount(0);
    await chip.click();
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");

    // The pick is what a send carries.
    const sent = page.waitForRequest((r) => r.url().endsWith("/api/chat/send") && r.method() === "POST");
    await page.getByTestId("composer-input").fill("which model?");
    await page.getByTestId("send-button").click();
    expect(((await sent).postDataJSON() as { provider?: string; model?: string })).toMatchObject({ provider: "mock", model: "mock-small" });
  });

  test("a list that cannot load says why, offers Retry, and an id can still be typed", async ({ page, server }) => {
    await gotoApp(page, server);
    await page.getByTestId("model-picker").click();
    await page.getByTestId("model-provider-anthropic").click();
    const status = page.getByTestId("model-list-status");
    await expect(status).toContainText("Couldn't load Anthropic's models.");
    const again = page.waitForRequest((r) => r.url().includes("/api/models?provider=anthropic"));
    await page.getByTestId("model-list-retry").click();
    await again;

    // Typed while Anthropic is shown: "Use <id> on Anthropic".
    await page.getByTestId("model-picker-search").fill("claude-x");
    await expect(page.getByTestId("model-use-typed")).toContainText('Use "claude-x" on Anthropic');
    await page.getByTestId("model-use-typed").click();
    const chip = page.getByTestId("model-picker");
    await expect(chip).toHaveAttribute("data-provider", "anthropic");
    await expect(chip).toHaveAttribute("data-model", "claude-x");
    await expect(chip).toHaveAttribute("data-state", "error");
    await expect(chip).toContainText("list failed");
  });

  test("a pick the provider does not offer is kept and shown amber, never swapped", async ({ page, server }) => {
    await gotoApp(page, server);
    await pickModel(page, "mock", "mock-xl");
    const chip = page.getByTestId("model-picker");
    await expect(chip).toHaveAttribute("data-state", "missing");
    await expect(chip).toContainText("mock-xl is not offered now");
    await chip.click();
    const row = page.getByTestId("model-option-mock-mock-xl");
    await expect(row).toContainText("not offered now");
    await expect(row).toHaveAttribute("aria-current", "true");
    await page.getByTestId("model-option-mock-mock-small").click();
    await expect(chip).toHaveAttribute("data-state", "ready");
  });

  test("a failed read keeps the last good list, marked out of date, until a read works", async ({ page, server }) => {
    await gotoApp(page, server);
    await page.getByTestId("model-picker").click();
    await expect(page.getByTestId("model-provider-mock")).toContainText("2 models, ready");
    const mockList = (url: URL) => url.pathname === "/api/models" && url.searchParams.get("provider") === "mock";
    await page.route(mockList, (route) => route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "the server went away" }) }));
    await page.getByTestId("model-list-refresh").click();
    await expect(page.getByTestId("model-list-status")).toContainText("This list may be out of date.");
    await expect(page.getByTestId("model-option-mock-mock-large")).toBeVisible();
    await expect(page.getByTestId("model-provider-mock")).toContainText("may be out of date");
    await page.unroute(mockList);
    await page.getByTestId("model-list-retry").click();
    await expect(page.getByTestId("model-list-status")).toHaveCount(0);
    await expect(page.getByTestId("model-provider-mock")).toContainText("2 models, ready");
  });

  test("favourites, recent picks, /model, and the default for new chats", async ({ page, server }) => {
    await gotoApp(page, server);
    const chip = page.getByTestId("model-picker");
    await chip.click();
    await page.getByTestId("model-fav-mock-mock-large").click();
    await expect(page.getByTestId("model-fav-mock-mock-large")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("model-view-favourites")).toContainText("1");
    await page.getByTestId("model-view-favourites").click();
    await expect(page.getByTestId("model-option-mock-mock-large")).toContainText("Demo AI");
    await page.getByTestId("model-option-mock-mock-large").click();
    await chip.click();
    await page.getByTestId("model-view-recent").click();
    await expect(page.getByTestId("model-option-mock-mock-large")).toBeVisible();
    // The star survives a reload (this browser).
    await page.keyboard.press("Escape");
    await gotoApp(page, server);
    await page.getByTestId("model-picker").click();
    await expect(page.getByTestId("model-view-favourites")).toContainText("1");
    await page.keyboard.press("Escape");

    // /model with one match picks it; with none it says so.
    const input = page.getByTestId("composer-input");
    await input.fill("/model small");
    await input.press("Enter");
    await expect(chip).toHaveAttribute("data-model", "mock-small");
    await expect(input).toHaveValue("");
    await input.fill("/model zzz-not-a-model");
    await input.press("Enter");
    await expect(page.getByTestId("composer-slash-note")).toContainText('No model matches "zzz-not-a-model"');

    // "Use for new chats" saves the default the way Settings does; then put it back.
    await pickModel(page, "mock", "mock-large");
    await chip.click();
    await page.getByTestId("model-set-default").click();
    await expect(page.getByTestId("model-is-default")).toBeVisible();
    const cfg = await page.request.get(`${server.baseURL}/api/config`, { headers: { "x-vault-token": server.token } });
    expect(((await cfg.json()) as { defaultModel: string }).defaultModel).toBe("mock-large");
    await page.getByTestId("model-option-mock-mock-small").click();
    await chip.click();
    await page.getByTestId("model-set-default").click();
    await expect(page.getByTestId("model-is-default")).toBeVisible();
    await page.keyboard.press("Escape");
  });

  test("the approval menu explains each mode and runs YOLO from its row", async ({ page, server }) => {
    await gotoApp(page, server);
    const chip = page.getByTestId("approval-mode");
    await expect(chip).toHaveAttribute("data-mode", "ask");
    // The same three names as the wizard and Settings; no raw mode id.
    await expect(chip).toContainText("Ask me");
    await chip.click();
    await expect(page.locator("[data-testid=approval-panel] .vs-approval-label")).toHaveText(["Ask me", "Ask before changes", "Don't ask"]);
    await expect(page.getByTestId("approval-ask")).toContainText("Studio asks before every action.");
    await expect(page.getByTestId("approval-trust")).toContainText("only before it runs commands, sends anything or saves memories");
    await expect(page.getByTestId("approval-ask")).toHaveAttribute("aria-checked", "true");
    // The timed fourth mode is behind More, with its warning.
    await expect(page.getByTestId("approval-yolo")).toHaveCount(0);
    await page.getByTestId("approval-more").click();
    await expect(page.getByTestId("approval-yolo")).toContainText("No limits (timed)");
    await expect(page.getByTestId("approval-yolo")).toContainText("The denylist still blocks.");
    await page.getByTestId("approval-trust").click();
    await expect(chip).toHaveAttribute("data-mode", "trust");
    await expect(chip).toContainText("Don't ask");

    await chip.click();
    await openTimedRow(page);
    await page.getByTestId("yolo-15").click();
    await expect(page.getByTestId("yolo-banner")).toBeVisible();
    await expect(chip).toHaveAttribute("data-mode", "yolo");
    await expect(chip).toContainText(/No limits \d+ min/);
    // Another mode ends the grant.
    await chip.click();
    await page.getByTestId("approval-ask").click();
    await expect(page.getByTestId("yolo-banner")).toBeHidden();
    await expect(chip).toHaveAttribute("data-mode", "ask");
  });

  test("the agent menu filters by name and description and picks with Enter", async ({ page, server }) => {
    await gotoApp(page, server);
    const chip = page.getByTestId("agent-picker");
    await chip.click();
    await expect(page.getByTestId("agent-picker-filter")).toBeFocused();
    await expect(page.getByTestId("agent-option-coder")).toContainText("tools");
    await page.getByTestId("agent-picker-filter").fill("read-only");
    await expect(page.getByTestId("agent-option-reviewer")).toBeVisible();
    await expect(page.getByTestId("agent-option-coder")).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("agent-picker-panel")).toHaveCount(0);
    await expect(chip).toHaveAttribute("data-value", "reviewer");
  });

  test.describe("on a phone", () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test("the picker is a bottom sheet with a Done button, and nothing covers the chips", async ({ page, server }) => {
      // The phone layout keeps the sidebar in a drawer, so wait for the box.
      await page.goto(appUrl(server));
      await page.getByTestId("composer-input").waitFor({ state: "visible" });
      await expect(page.getByTestId("model-picker")).toHaveAttribute("data-state", "ready");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      for (const id of ["agent-picker", "model-picker", "approval-mode", "send-button", "composer-budget-prompt-dismiss"]) {
        const covered = await page.evaluate((testId) => {
          const el = document.querySelector(`[data-testid="${testId}"]`);
          if (!el) return "";
          const r = el.getBoundingClientRect();
          const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return at && el.contains(at) ? "" : (at?.getAttribute("data-testid") ?? at?.className ?? "nothing");
        }, id);
        expect(covered, `${id} is covered by ${covered}`).toBe("");
      }
      await page.getByTestId("model-picker").click();
      const sheet = page.getByTestId("model-picker-panel");
      await expect(sheet).toHaveAttribute("data-sheet", "true");
      const box = (await sheet.boundingBox())!;
      expect(box.x).toBe(0);
      expect(Math.round(box.width)).toBe(390);
      await page.getByTestId("model-option-mock-mock-large").click();
      await expect(sheet).toHaveCount(0);
      await page.getByTestId("model-picker").click();
      await page.getByTestId("model-picker-panel-done").click();
      await expect(page.getByTestId("model-picker-panel")).toHaveCount(0);
      await expect(page.getByTestId("model-picker")).toHaveAttribute("data-model", "mock-large");
    });
  });
});
