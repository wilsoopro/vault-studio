/**
 * web/src/components/OnboardingPrompts.tsx — S1 onboarding: the two one-line
 * first-run prompts (rules in ../lib/onboarding.ts).
 *
 *  - ProviderSetupPrompt: "Set up a provider in Settings to talk to a real
 *    model", with a button that opens Settings scrolled to Providers. Shown
 *    by the Chat transcript while the pane uses the mock provider, or after
 *    a credentials/provider send error.
 *  - BudgetPromptLink: "Set a monthly budget", which opens Usage on the
 *    budget form, plus a Dismiss that persists (this browser). Shown by the
 *    Usage overlay and the composer while the budget is off.
 */
import { useStore } from "../store";

export function ProviderSetupPrompt() {
  const openProviderSetup = useStore((s) => s.openProviderSetup);
  return (
    <div className="vs-card" data-testid="provider-setup-prompt" role="note" style={{ padding: "10px 12px", margin: "12px auto", maxWidth: 520, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
      <span style={{ flex: 1, minWidth: 200 }}>Set up a provider in Settings to talk to a real model</span>
      <button type="button" className="vs-btn" data-testid="provider-setup-open" onClick={openProviderSetup}>
        Open Settings → Providers
      </button>
    </div>
  );
}

/**
 * `onOpen` overrides what the link does (the Usage overlay is already open,
 * so there it only focuses the form); by default it opens Usage on the form.
 */
export function BudgetPromptLink({ testid, onOpen }: { testid: string; onOpen?: () => void }) {
  const openBudgetSetup = useStore((s) => s.openBudgetSetup);
  const dismiss = useStore((s) => s.dismissBudgetPrompt);
  return (
    <span className="vs-budget-prompt" data-testid={testid} style={{ display: "inline-flex", gap: 4, alignItems: "center", fontSize: 12 }}>
      <button type="button" className="vs-link" data-testid={`${testid}-open`} onClick={onOpen ?? openBudgetSetup}>
        Set a monthly budget
      </button>
      <button type="button" className="vs-btn-ghost vs-btn" data-testid={`${testid}-dismiss`} aria-label="Dismiss the budget prompt" title="Dismiss" onClick={dismiss} style={{ padding: "0 6px" }}>
        ×
      </button>
    </span>
  );
}
