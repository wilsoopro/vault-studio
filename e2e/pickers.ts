/**
 * e2e/pickers.ts — drive the composer's Agent, Model and Approval chips
 * (model picker design 2026-12-11). Each chip opens its menu; these helpers
 * open it, pick, and leave it closed, so a spec reads as what the user does.
 * `scope` is the page or one pane (a menu is rendered inside its composer).
 */
import { expect, type Locator, type Page } from "@playwright/test";

type Scope = Page | Locator;

/** Pick an agent from the agent menu. */
export async function pickAgent(scope: Scope, name: string): Promise<void> {
  await scope.getByTestId("agent-picker").first().click();
  await scope.getByTestId(`agent-option-${name}`).click();
  await expect(scope.getByTestId("agent-picker").first()).toHaveAttribute("data-value", name);
}

/**
 * Pick a model on a provider. A model the provider's list carries is clicked;
 * otherwise (a provider whose list cannot load here, as anthropic in the e2e
 * config) the id is typed and "Use <id>" picks it.
 */
export async function pickModel(scope: Scope, provider: string, model: string): Promise<void> {
  const chip = scope.getByTestId("model-picker").first();
  await chip.click();
  await scope.getByTestId(`model-provider-${provider}`).click();
  const row = scope.getByTestId(`model-option-${provider}-${model}`);
  if (await row.isVisible().catch(() => false)) {
    await row.click();
  } else {
    await scope.getByTestId("model-picker-search").fill(model);
    await scope.getByTestId("model-use-typed").click();
  }
  await expect(chip).toHaveAttribute("data-provider", provider);
  await expect(chip).toHaveAttribute("data-model", model);
}

/** Choose an approval mode other than YOLO. */
export async function pickApproval(scope: Scope, mode: "ask" | "trust-reads" | "trust"): Promise<void> {
  await scope.getByTestId("approval-mode").first().click();
  await scope.getByTestId(`approval-${mode}`).click();
  await expect(scope.getByTestId("approval-mode").first()).toHaveAttribute("data-mode", mode);
}

/**
 * In the open approval menu, show the timed mode's row ("No limits (timed)").
 * It sits behind More, and is already open while the timed mode runs.
 */
export async function openTimedRow(scope: Scope): Promise<void> {
  const more = scope.getByTestId("approval-more");
  if ((await more.getAttribute("aria-expanded")) !== "true") await more.click();
  await expect(scope.getByTestId("approval-yolo")).toBeVisible();
}

/** Start YOLO for one of its offered durations. */
export async function startYolo(scope: Scope, minutes: 15 | 30 | 60): Promise<void> {
  await scope.getByTestId("approval-mode").first().click();
  await openTimedRow(scope);
  await scope.getByTestId(`yolo-${minutes}`).click();
}
