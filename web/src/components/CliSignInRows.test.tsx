/**
 * web/src/components/CliSignInRows.test.tsx — the short agent-tool sign-in
 * rows in Your AI Basics: only tools found on this computer, their state in
 * one word, one button each.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CliSignInRowsView, cliSignInWord, type CliSignInRow } from "./CliSignInRows";

const row = (over: Partial<CliSignInRow>): CliSignInRow => ({ id: "claude", label: "Claude Code", installed: true, auth: "ok", ...over });
const render = (clis: CliSignInRow[] | undefined) => renderToStaticMarkup(<CliSignInRowsView clis={clis} onOpen={() => {}} />);

describe("CliSignInRowsView", () => {
  it("shows nothing before the check ends, and nothing when no agent tool is installed", () => {
    expect(render(undefined)).toBe("");
    expect(render([row({ installed: false, auth: "unknown" })])).toBe("");
  });

  it("one row per installed tool: its name, one state word and one button", () => {
    const html = render([
      row({}),
      row({ id: "codex", label: "Codex CLI", auth: "login-needed" }),
      row({ id: "kiro", label: "Kiro CLI", installed: false, auth: "unknown" }),
    ]);
    expect(html.match(/<li /g)).toHaveLength(2);
    expect(html).toMatch(/data-testid="cli-signin-claude" data-auth="ok"/);
    expect(html).toMatch(/data-testid="cli-signin-open-claude"[^>]*>Signed in</);
    expect(html).toMatch(/data-testid="cli-signin-codex" data-auth="login-needed"/);
    expect(html).toMatch(/data-testid="cli-signin-open-codex" aria-label="Codex CLI: Not signed in\. Open its settings\."[^>]*>Not signed in</);
    expect(html).not.toContain("Kiro CLI");
    expect(html.match(/<button/g)).toHaveLength(2);
    // A list with a plain name for screen readers.
    expect(html).toContain('aria-label="Agent tools on this computer"');
  });

  it("a tick only for a signed-in tool, and nothing in red", () => {
    const html = render([row({}), row({ id: "codex", label: "Codex CLI", auth: "login-needed" })]);
    expect(html.match(/<svg/g)).toHaveLength(1);
    expect(html).not.toContain("var(--danger)");
  });

  it("names every state in plain words", () => {
    expect([cliSignInWord("ok"), cliSignInWord("login-needed"), cliSignInWord("unknown")]).toEqual(["Signed in", "Not signed in", "Not checked"]);
  });
});
