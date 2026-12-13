/**
 * web/src/components/CliEngineRow.test.tsx — W1-B Settings > Agent CLIs rows:
 * each engine shows its status, the three toggles, a "How to log in"
 * expander with the CLI's OWN commands, and its honest capability label —
 * pinned here word for word so the wording cannot drift silently. Rendered
 * with react-dom/server (node).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { CliId, CliStatus } from "@shared/types";
import { CLI_CAPABILITY_LABEL, CLI_INSTALL, CLI_LOGIN_STEPS, cliCapabilityLabel } from "../../../shared/cli-engines";
import { CliEngineRow, cliNextStep, cliStatusText, ownConfigCost } from "./CliEngineRow";

function status(id: CliId, over: Partial<CliStatus> = {}): CliStatus {
  return {
    id,
    label: id,
    binary: id,
    installed: true,
    auth: "ok",
    loginHint: `run ${id}`,
    installHint: `install ${id}`,
    engineEnabled: false,
    chatEnabled: false,
    useOwnConfig: false,
    ...over,
  };
}
const render = (c: CliStatus) => renderToStaticMarkup(<CliEngineRow cli={c} path="" onPath={() => {}} onSave={() => {}} />);
// renderToStaticMarkup escapes quotes / ampersands; compare against the same escaping.
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

describe("CliEngineRow", () => {
  it("pins the honest labels (FINAL-REVIEW item 10) and shows them on the right rows", () => {
    expect(Object.keys(CLI_CAPABILITY_LABEL).sort()).toEqual(["antigravity", "claude", "codex", "kiro"]);
    expect(CLI_CAPABILITY_LABEL.claude).toMatch(/^Phone Remote Control is not available on Bedrock/);
    expect(CLI_CAPABILITY_LABEL.codex).toBe("Phone use needs the Codex desktop app.");
    expect(CLI_CAPABILITY_LABEL.kiro).toBeNull();
    expect(render(status("codex"))).toContain(`data-testid="cli-label-codex"`);
    expect(render(status("codex"))).toContain(esc(CLI_CAPABILITY_LABEL.codex!));
    expect(render(status("kiro"))).not.toContain("cli-label-kiro");
  });

  it("shows the Bedrock line on the Claude row only while Bedrock is the chosen provider", () => {
    const claude = (bedrockChosen: boolean) =>
      renderToStaticMarkup(<CliEngineRow cli={status("claude")} path="" onPath={() => {}} onSave={() => {}} bedrockChosen={bedrockChosen} />);
    expect(claude(true)).toContain(`data-testid="cli-label-claude"`);
    expect(claude(true)).toContain(esc(CLI_CAPABILITY_LABEL.claude!));
    expect(claude(false)).not.toContain("cli-label-claude");
    // The default (an older caller that passes nothing) is not Bedrock.
    expect(render(status("claude"))).not.toContain("Phone Remote Control");
    expect(cliCapabilityLabel("claude", { bedrockChosen: false })).toBeNull();
    expect(cliCapabilityLabel("claude", { bedrockChosen: true })).toBe(CLI_CAPABILITY_LABEL.claude);
    // The other tools' lines do not depend on the provider.
    expect(cliCapabilityLabel("codex", { bedrockChosen: false })).toBe(CLI_CAPABILITY_LABEL.codex);
    expect(cliCapabilityLabel("kiro", { bedrockChosen: true })).toBeNull();
  });

  it("has the three toggles and a How to log in expander with each CLI's exact commands", () => {
    const want: Record<CliId, string[]> = {
      kiro: ["kiro-cli login"],
      claude: ["claude", "/status"],
      antigravity: ["agy", "agy -p /quota"],
      codex: ["codex login --device-auth"],
    };
    for (const id of Object.keys(want) as CliId[]) {
      const html = render(status(id));
      for (const t of ["cli-chat-", "cli-engine-", "cli-own-", "cli-howto-"]) expect(html).toContain(`data-testid="${t}${id}"`);
      expect(html).toContain("Use for chat");
      expect(html).toContain("Use for builds");
      expect(html).toContain("Use my own agents &amp; plugins");
      expect(html).toContain("How to sign in by hand");
      // The two ticks say what they do, and the row's fold is not a second "Advanced".
      expect(html).toContain("Use for chat adds it to the list of AIs you can pick in a chat.");
      expect(html).toContain(`More options for ${id}`);
      const cmds = CLI_LOGIN_STEPS[id].map((s) => s.cmd);
      expect(cmds).toEqual(expect.arrayContaining(want[id]));
      for (const c of cmds) expect(html).toContain(`<code class="mono">${esc(c)}</code>`);
    }
    expect(Object.keys(CLI_LOGIN_STEPS)).not.toContain("gemini");
    // Never a field that collects a login.
    expect(render(status("claude"))).not.toMatch(/type="password"|token/i);
  });

  it("status: the same words as the Tools board and Connections", () => {
    expect(cliStatusText({ installed: false, auth: "unknown" })).toBe("Not installed");
    expect(cliStatusText({ installed: true, auth: "login-needed" })).toBe("Sign-in needed");
    expect(cliStatusText({ installed: true, auth: "ok" })).toBe("Signed in");
    expect(cliStatusText({ installed: true, auth: "unknown" })).toBe("Installed, sign-in not checked");
  });

  it("sign-in section (2026-12-05): one next step per state, one filled button, and the chat default is marked", () => {
    const row = (c: CliStatus, extra: { isDefault?: boolean; busy?: boolean } = {}) =>
      renderToStaticMarkup(<CliEngineRow cli={c} path="" onPath={() => {}} onSave={() => {}} onLogin={() => {}} onMakeDefault={() => {}} {...extra} />);
    const filled = (html: string, testId: string) => new RegExp(`class="vs-btn" data-testid="${testId}"`).test(html);
    // Not signed in: Sign in is the filled button; no Make default yet.
    const needs = row(status("kiro", { auth: "login-needed" }));
    expect(needs).toMatch(/class="vs-chip vs-chip-warn" data-testid="cli-installed-kiro">Sign-in needed</);
    expect(filled(needs, "cli-signin-kiro")).toBe(true);
    expect(needs).not.toContain("cli-make-default-kiro");
    expect(needs).toContain("Press Sign in and finish in the window that opens.");
    // Signed in, not the default: Make default is the filled button, Sign in again steps back.
    const ready = row(status("kiro"));
    expect(ready).toMatch(/class="vs-chip vs-chip-ok" data-testid="cli-installed-kiro">Signed in</);
    expect(filled(ready, "cli-make-default-kiro")).toBe(true);
    expect(ready).toMatch(/class="vs-btn-ghost vs-btn" data-testid="cli-signin-kiro">Sign in again</);
    expect(ready).not.toContain("cli-default-kiro");
    // The chat default: marked, and nothing left to press but Sign in again.
    const def = row(status("kiro", { chatEnabled: true, chatProvider: "kiro" }), { isDefault: true });
    expect(def).toMatch(/data-testid="cli-default-kiro">Chat default</);
    expect(def).not.toContain("cli-make-default-kiro");
    expect(def).toContain("Chat uses this tool.");
    // Not installed: no Sign in, no Make default, and the line says what to do.
    const missing = row(status("codex", { installed: false, auth: "unknown" }));
    expect(missing).not.toContain("cli-signin-codex");
    expect(missing).not.toContain("cli-make-default-codex");
    // A grey "Not installed" chip, one short grey line and one Install button to the official page.
    expect(missing).toMatch(/class="vs-chip" data-testid="cli-installed-codex">Not installed</);
    expect(missing).toContain("Press Install, then Check again.");
    expect(missing).toMatch(new RegExp(`class="vs-btn" data-testid="cli-install-codex" href="${CLI_INSTALL.codex.docs}" target="_blank"`));
    expect(missing).not.toContain("could not find");
    expect(missing).not.toContain("cli-label-codex");
    expect(missing.split("<details")[0]).not.toMatch(/var\(--danger\)|install codex/);
    // The long install hint is still there, inside the Advanced fold.
    expect(missing.split('data-testid="cli-advanced-codex"')[1]).toContain("install codex");
    // An installed tool has no Install button.
    expect(row(status("codex"))).not.toContain("cli-install-codex");
    // While a save or check runs the buttons wait.
    expect(row(status("kiro"), { busy: true })).toMatch(/data-testid="cli-make-default-kiro" disabled=""/);
    // Without the callback (an older caller) there is no Make default button.
    expect(render(status("kiro"))).not.toContain("cli-make-default-kiro");
    expect(cliNextStep({ installed: true, auth: "unknown", label: "Antigravity CLI" })).toMatch(/no sign-in check Studio can run/);
    expect(cliNextStep({ installed: true, auth: "ok", label: "Kiro CLI" })).toBe("Signed in. Press Make default to chat through it.");
  });

  it("kiro with own config: the agent dropdown lists the agents and selects the chosen one; others have none", () => {
    const html = render(status("kiro", { useOwnConfig: true, agentName: "gpu-coder", agents: ["alpha", "gpu-coder"] }));
    expect(html).toContain('data-testid="cli-agent-kiro"');
    expect(html).toMatch(/<option value="gpu-coder" selected="">gpu-coder<\/option>/);
    expect(html).toContain('data-testid="cli-own-note-kiro"');
    expect(html).toContain("Kiro builds always use the confined profile");
    expect(render(status("kiro"))).not.toContain("cli-agent-kiro");
    expect(render(status("claude", { useOwnConfig: true }))).not.toContain("cli-agent-");
  });

  it("own config: the note names what a Kiro chat loses, and the confirm step is closed until the box is ticked (review m6)", () => {
    const kiro = ownConfigCost("kiro");
    for (const w of ["token", "secrets.json", "~/.aws", "~/.ssh", "deniedPaths"]) expect(kiro).toContain(w);
    const html = render(status("kiro", { useOwnConfig: true, agents: [] }));
    expect(html).toContain(esc(kiro).replace(/'/g, "&#x27;"));
    expect(ownConfigCost("claude")).toMatch(/not only the workspace roots/);
    // No dialog is rendered until the user ticks the box.
    expect(render(status("kiro"))).not.toContain("cli-own-confirm-kiro");
  });

  it("names no internal installer in any step (review m7)", () => {
    for (const id of Object.keys(CLI_LOGIN_STEPS) as CliId[]) {
      for (const s of CLI_LOGIN_STEPS[id]) expect(`${s.cmd} ${s.note}`).not.toMatch(/tool\s*box|tool manager/i);
    }
    expect(CLI_LOGIN_STEPS.kiro[0]!.note).toContain("kiro.dev");
  });
});
