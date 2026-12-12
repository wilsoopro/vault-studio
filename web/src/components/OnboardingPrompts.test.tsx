/**
 * web/src/components/OnboardingPrompts.test.tsx — S1 onboarding: the two
 * prompts render their text and testids, and the store actions behind them
 * open the right overlay section. The show/hide rules are pure and tested in
 * lib/onboarding.test.ts (react-dom/server renders zustand's INITIAL state,
 * so a store-driven Transcript cannot be rendered with a seeded state here).
 * The api client is mocked (no network).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../api/client", () => ({
  login: vi.fn(async () => undefined),
  subscribeSession: vi.fn(() => ({ ready: Promise.resolve(), close: vi.fn() })),
  api: { getUsageReport: vi.fn(async () => ({})) },
}));

const { useStore } = await import("../store");
const { BudgetPromptLink, ProviderSetupPrompt } = await import("./OnboardingPrompts");

describe("onboarding prompts", () => {
  it("the provider prompt says what to do and has the Settings button", () => {
    const html = renderToStaticMarkup(<ProviderSetupPrompt />);
    expect(html).toContain('data-testid="provider-setup-prompt"');
    expect(html).toContain("Pick a real AI in Settings to get answers.");
    expect(html).toContain('data-testid="provider-setup-open"');
    expect(html).toContain("Open Settings<");
    // The chat pane says AI, never the raw word provider.
    expect(html.replace(/data-testid="[^"]*"/g, "")).not.toMatch(/provider/i);
  });

  it("the budget link has an open and a dismiss control under its testid", () => {
    const link = renderToStaticMarkup(<BudgetPromptLink testid="composer-budget-prompt" />);
    expect(link).toContain("Set a monthly budget");
    expect(link).toContain('data-testid="composer-budget-prompt-open"');
    expect(link).toContain('data-testid="composer-budget-prompt-dismiss"');
    expect(link).toContain('aria-label="Dismiss the budget prompt"');
  });
});

describe("onboarding store actions", () => {
  it("openProviderSetup opens Settings focused on Providers; clearOverlayFocus clears it", () => {
    useStore.setState({ settingsOpen: false, settingsFocus: undefined });
    useStore.getState().openProviderSetup();
    expect(useStore.getState()).toMatchObject({ settingsOpen: true, settingsFocus: "providers" });
    useStore.getState().clearOverlayFocus();
    expect(useStore.getState().settingsFocus).toBeUndefined();
  });

  it("openBudgetSetup opens Usage focused on the budget form", () => {
    useStore.setState({ usageOpen: false, usageFocus: undefined });
    useStore.getState().openBudgetSetup();
    expect(useStore.getState()).toMatchObject({ usageOpen: true, usageFocus: "budget" });
  });

  it("dismissBudgetPrompt sets the flag", () => {
    useStore.setState({ budgetPromptDismissed: false });
    useStore.getState().dismissBudgetPrompt();
    expect(useStore.getState().budgetPromptDismissed).toBe(true);
  });
});
