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
import { CLI_CAPABILITY_LABEL, CLI_LOGIN_STEPS } from "../../../shared/cli-engines";
import { CliEngineRow, cliStatusText, ownConfigCost } from "./CliEngineRow";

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
    expect(CLI_CAPABILITY_LABEL.gemini).toContain("Google sign-in, API key or Vertex AI");
    expect(CLI_CAPABILITY_LABEL.claude).toMatch(/^Phone Remote Control is not available on Bedrock/);
    expect(CLI_CAPABILITY_LABEL.codex).toBe("Phone use needs the Codex desktop app.");
    expect(CLI_CAPABILITY_LABEL.kiro).toBeNull();
    for (const id of ["gemini", "claude", "codex"] as const) {
      expect(render(status(id))).toContain(`data-testid="cli-label-${id}"`);
      expect(render(status(id))).toContain(esc(CLI_CAPABILITY_LABEL[id]!));
    }
    expect(render(status("kiro"))).not.toContain("cli-label-kiro");
  });

  it("has the three toggles and a How to log in expander with each CLI's exact commands", () => {
    const want: Record<CliId, string[]> = {
      kiro: ["kiro-cli login"],
      claude: ["claude", "/status"],
      gemini: ["gemini"],
      antigravity: ["agy", "agy -p /quota"],
      codex: ["codex login --device-auth"],
    };
    for (const id of Object.keys(want) as CliId[]) {
      const html = render(status(id));
      for (const t of ["cli-chat-", "cli-engine-", "cli-own-", "cli-howto-"]) expect(html).toContain(`data-testid="${t}${id}"`);
      expect(html).toContain("Use for chat");
      expect(html).toContain("Use for builds");
      expect(html).toContain("Use my own agents &amp; plugins");
      expect(html).toContain("How to log in");
      const cmds = CLI_LOGIN_STEPS[id].map((s) => s.cmd);
      expect(cmds).toEqual(expect.arrayContaining(want[id]));
      for (const c of cmds) expect(html).toContain(`<code class="mono">${esc(c)}</code>`);
    }
    expect(CLI_LOGIN_STEPS.gemini[0]!.note).toMatch(/GEMINI_API_KEY/);
    // Never a field that collects a login.
    expect(render(status("claude"))).not.toMatch(/type="password"|token/i);
  });

  it("status: the same words as the Tools board and Connections", () => {
    expect(cliStatusText({ installed: false, auth: "unknown" })).toBe("Not detected on host");
    expect(cliStatusText({ installed: true, auth: "login-needed" })).toBe("Sign-in needed");
    expect(cliStatusText({ installed: true, auth: "ok" })).toBe("Login reported by CLI");
    expect(cliStatusText({ installed: true, auth: "unknown" })).toBe("Installed · login unverified");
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
