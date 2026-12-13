/**
 * web/src/components/AgentAccess.test.tsx — the agent form's two "what may it
 * use?" questions (rendered with react-dom/server, node): three choices
 * each, a tick list under "Choose...", and the typed list in a closed fold.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TOOL_GROUPS } from "../lib/agent-access";
import { AppsChoiceView, ToolsChoiceView } from "./AgentAccess";

const noop = () => {};
/** The page before any fold is opened. */
const firstView = (html: string): string => html.replace(/<details.*?<\/details>/g, "");
const tools = (mode: "all" | "read" | "choose", text = ""): string => renderToStaticMarkup(<ToolsChoiceView mode={mode} text={text} onMode={noop} onText={noop} />);
const APPS = [{ id: "ms365-outlook", name: "Outlook" }, { id: "gdrive", name: "Google Drive" }];
const appsWith = (list: typeof APPS | undefined, mode: "none" | "all" | "choose", text = ""): string => renderToStaticMarkup(<AppsChoiceView mode={mode} text={text} apps={list} onMode={noop} onText={noop} />);
const apps = (mode: "none" | "all" | "choose", text = ""): string => appsWith(APPS, mode, text);

describe("ToolsChoiceView", () => {
  it("All tools: three choices, the first picked, no tick list and no tool id in the first view", () => {
    const html = tools("all");

    expect(html).toMatch(/data-testid="agent-tools-mode-all" name="agent-tools-mode" checked=""\/> All tools/);
    expect(html).toContain("Read only");
    expect(html).toContain("Choose...");
    expect(html).not.toContain("agent-tools-list");
    expect(firstView(html)).not.toMatch(/read_file|write_file/);
  });

  it("Choose...: one tick box per tool row with its plain name and help line, ticked from the list", () => {
    const html = tools("choose", "read_file, list_dir, shell");

    for (const g of TOOL_GROUPS) {
      expect(html).toContain(`data-testid="agent-tool-${g.id}"`);
      expect(html).toContain(g.help);
    }
    expect(html).toMatch(/data-testid="agent-tool-read" aria-describedby="agent-tool-read-help" checked=""\/> Read files/);
    expect(html).toMatch(/data-testid="agent-tool-run" aria-describedby="agent-tool-run-help" checked=""\/> Run commands/);
    expect(html).toMatch(/data-testid="agent-tool-change" aria-describedby="agent-tool-change-help"\/> Change files/);
  });

  it("the typed box is in a closed fold and holds the list as stored", () => {
    const html = tools("choose", "shell, my_plugin_tool");

    expect(html).toMatch(/<details class="vs-access-fold" data-testid="agent-tools-fold"><summary>Type the names instead<\/summary>/);
    expect(html).not.toContain("<details open");
    expect(html).toMatch(/data-testid="agent-tools"[^>]*value="shell, my_plugin_tool"/);
  });

  it("an id no tick box stands for is kept and named under the fold", () => {
    const html = tools("choose", "shell, my_plugin_tool");

    expect(html).toMatch(/data-testid="agent-tools-kept">Also allowed, kept as typed: <span class="mono">my_plugin_tool<\/span>/);
    expect(tools("choose", "shell")).not.toContain("agent-tools-kept");
  });
});

describe("AppsChoiceView", () => {
  it("None: three choices, the first picked, and no list", () => {
    const html = apps("none");

    expect(html).toMatch(/data-testid="agent-apps-mode-none" name="agent-apps-mode" checked=""\/> None/);
    expect(html).toContain("All my apps");
    expect(html).not.toContain("agent-apps-list");
  });

  it("Choose...: the user's apps by their plain names, ticked from the list, never the id as the label", () => {
    const html = apps("choose", "gdrive");

    expect(html).toMatch(/data-testid="agent-app-gdrive" checked=""\/> Google Drive/);
    expect(html).toMatch(/data-testid="agent-app-ms365-outlook"\/> Outlook/);
    expect(firstView(html)).not.toMatch(/>\s*ms365-outlook\s*</);
  });

  it("Choose... says so while the apps are read, and when there are none", () => {
    expect(appsWith(undefined, "choose")).toContain("Loading your apps…");
    expect(appsWith([], "choose")).toContain("You have no connected apps yet. Add one under Apps.");
  });

  it("an id that is not one of the user's apps is kept and named under the closed fold", () => {
    const html = apps("choose", "gdrive, gone-app");

    expect(html).toMatch(/<details class="vs-access-fold" data-testid="agent-apps-fold"><summary>Type the names instead<\/summary>/);
    expect(html).toMatch(/data-testid="agent-mcp"[^>]*value="gdrive, gone-app"/);
    expect(html).toMatch(/data-testid="agent-apps-kept">Also allowed, not in your apps now: <span class="mono">gone-app<\/span>/);
  });
});
