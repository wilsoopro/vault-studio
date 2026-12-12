/**
 * web/src/components/ToolsBoard.test.tsx — Settings > Tools & connections
 * (react-dom/server, node): the board renders every tool group with honest
 * "Not checked" status before any check, Install/Sign in show only the
 * official commands to copy, and nothing on the board collects a secret.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CLI_INSTALL, CLI_LOGIN_STEPS, NPM_REGISTRY_NOTE } from "@shared/cli-engines";
import { InstallHelp, SignInHelp, ToolsBoard } from "./ToolsBoard";
import { bedrockTile, cliTile, CLI_TILES } from "../lib/tool-board";

const noop = () => {};

describe("ToolsBoard", () => {
  it("shows every tool, unchecked, with Check all and no secret field", () => {
    const html = renderToStaticMarkup(<ToolsBoard autoCheck={false} onOpen={noop} />);
    for (const id of ["claude", "antigravity", "kiro", "codex", "bedrock", "anthropic", "openai", "mcp", "skills", "userscripts"]) {
      expect(html).toContain(`data-testid="tool-tile-${id}"`);
      expect(html).toContain(`data-testid="tool-open-${id}"`);
    }
    // Site Decoder needs an outside program: no tile until the server says it was found.
    expect(html).not.toContain('data-testid="tool-tile-slacker"');
    expect(html).toContain('data-testid="tools-check-all"');
    expect(html).toContain("Not checked yet. Click Check all to start.");
    expect(html).not.toMatch(/<input|type="password"/);
    // Nothing offers an Install or Sign in before a check has said what is true.
    expect(html).not.toContain('data-testid="tool-install-');
    expect(html).not.toContain('data-testid="tool-signin-');
  });
});

describe("Install and Sign in help", () => {
  it("Install shows the official npm command, the mirror note and the vendor page", () => {
    const tile = cliTile(CLI_TILES.find((t) => t.id === "codex")!, { id: "codex", installed: false, auth: "unknown" } as never, false, false);
    const html = renderToStaticMarkup(<InstallHelp tile={tile} />);
    expect(html).toContain(CLI_INSTALL.codex.cmd!);
    expect(html).toContain(NPM_REGISTRY_NOTE.slice(0, 30));
    expect(html).toContain(`href="${CLI_INSTALL.codex.docs}"`);
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("Kiro has no guessed command: only its official page", () => {
    const tile = cliTile(CLI_TILES.find((t) => t.id === "kiro")!, { id: "kiro", installed: false, auth: "unknown" } as never, false, false);
    const html = renderToStaticMarkup(<InstallHelp tile={tile} />);
    expect(html).not.toContain("<code>");
    expect(html).toContain(`href="${CLI_INSTALL.kiro.docs}"`);
  });

  it("the AWS CLI tile links the official install page", () => {
    const tile = bedrockTile(undefined, { cli: { installed: false }, configFile: "missing", profiles: [] }, false, {}, false);
    expect(renderToStaticMarkup(<InstallHelp tile={tile} />)).toContain("docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html");
  });

  it("Sign in lists the CLI's own login commands, never a login field", () => {
    const tile = cliTile(CLI_TILES.find((t) => t.id === "claude")!, { id: "claude", installed: true, auth: "login-needed" } as never, false, false);
    const html = renderToStaticMarkup(<SignInHelp tile={tile} />);
    for (const s of CLI_LOGIN_STEPS.claude) expect(html).toContain(`<code>${s.cmd}</code>`);
    expect(html).not.toMatch(/<input/);
  });
});
