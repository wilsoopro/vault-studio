/**
 * web/src/lib/agent-access.test.ts — the agent form's tool and app choices
 * map to the stored lists and back without changing their format, and an id
 * no tick box stands for is kept.
 */
import { describe, expect, it } from "vitest";
import {
  READ_ONLY_TOOLS,
  TOOL_GROUPS,
  appsModeOf,
  appsTextFor,
  idsText,
  keptAppIds,
  keptToolIds,
  parseIds,
  storedApps,
  storedTools,
  tickedGroups,
  toggleApp,
  toggleGroup,
  toolsModeOf,
  toolsTextFor,
} from "./agent-access";

const words = (s: string): number => s.trim().split(/\s+/).length;
const ALL_IDS = TOOL_GROUPS.flatMap((g) => g.tools);

describe("the tool rows", () => {
  it("cover every built-in tool id once", () => {
    expect([...ALL_IDS].sort()).toEqual(["edit_file", "glob", "grep", "list_dir", "memory", "read_file", "shell", "site_decoder", "spawn_subagent", "todo", "web_fetch", "write_file"]);
    expect(new Set(ALL_IDS).size).toBe(ALL_IDS.length);
  });

  it("each has a plain name and one help line of 12 words or fewer", () => {
    for (const g of TOOL_GROUPS) {
      expect(g.name).not.toMatch(/_/);
      expect(words(g.help), g.name).toBeLessThanOrEqual(12);
    }
  });

  it("Read only is the tools that read and search files", () => {
    expect(READ_ONLY_TOOLS).toEqual(["read_file", "list_dir", "glob", "grep"]);
  });
});

describe("parseIds", () => {
  it.each([
    ["", []],
    [" read_file ,, grep ", ["read_file", "grep"]],
    ["a, b, a", ["a", "b"]],
  ])("reads %j", (text, ids) => {
    expect(parseIds(text)).toEqual(ids);
  });
});

describe("tools: stored value to choice", () => {
  it.each([
    [undefined, "all"],
    [[], "choose"],
    [["read_file", "list_dir", "glob", "grep"], "read"],
    [["grep", "glob", "list_dir", "read_file"], "read"],
    [["read_file"], "choose"],
    [["read_file", "list_dir", "glob", "grep", "shell"], "choose"],
  ] as const)("%j is %s", (tools, mode) => {
    expect(toolsModeOf(tools)).toBe(mode);
  });
});

describe("tools: choice to stored value", () => {
  it("All tools stores no list, so the server allows every tool", () => {
    expect(storedTools("all", "")).toBeUndefined();
    expect(storedTools("all", "read_file")).toBeUndefined();
  });

  it("Read only stores the four read tools", () => {
    expect(storedTools("read", "")).toEqual(["read_file", "list_dir", "glob", "grep"]);
  });

  it("Choose... stores the ids as listed, unknown ones included, and nothing ticked is an empty list", () => {
    expect(storedTools("choose", "shell, my_plugin_tool")).toEqual(["shell", "my_plugin_tool"]);
    expect(storedTools("choose", "")).toEqual([]);
  });

  it.each([[undefined], [[]], [["read_file", "list_dir", "glob", "grep"]], [["shell", "my_plugin_tool"]], [["read_file"]]] as const)("%j survives a round trip", (tools) => {
    const stored = storedTools(toolsModeOf(tools), idsText(tools ?? []));

    expect(stored).toEqual(tools);
  });
});

describe("tools: picking a choice", () => {
  it("Choose... after All tools starts with every box ticked", () => {
    const text = toolsTextFor("choose", "");

    expect(tickedGroups(parseIds(text))).toEqual(TOOL_GROUPS.map((g) => g.id));
  });

  it("Choose... keeps a list that is already there", () => {
    expect(toolsTextFor("choose", "shell, my_plugin_tool")).toBe("shell, my_plugin_tool");
  });

  it("All tools shows no list and Read only shows its four", () => {
    expect(toolsTextFor("all", "shell")).toBe("");
    expect(toolsTextFor("read", "shell")).toBe("read_file, list_dir, glob, grep");
  });
});

describe("the tool tick list", () => {
  it("a box is ticked only when every tool it stands for is listed", () => {
    expect(tickedGroups(["read_file", "list_dir", "shell"])).toEqual(["read", "run"]);
    expect(tickedGroups(["read_file"])).toEqual([]);
  });

  it("ticking adds the group's tools and unticking takes them out, leaving the rest", () => {
    expect(toggleGroup(["shell", "my_plugin_tool"], "change", true)).toEqual(["shell", "my_plugin_tool", "write_file", "edit_file"]);
    expect(toggleGroup(["shell", "write_file", "my_plugin_tool", "edit_file"], "change", false)).toEqual(["shell", "my_plugin_tool"]);
    expect(toggleGroup(["shell"], "no-such-group", true)).toEqual(["shell"]);
  });

  it("ticking a half-listed group completes it without a repeat", () => {
    expect(toggleGroup(["read_file"], "read", true)).toEqual(["read_file", "list_dir"]);
  });

  it("an unknown id and half of a group are kept and named", () => {
    expect(keptToolIds(["shell", "my_plugin_tool", "read_file"])).toEqual(["my_plugin_tool", "read_file"]);
    expect(keptToolIds(["shell"])).toEqual([]);
  });
});

describe("apps: stored value to choice and back", () => {
  it.each([
    [undefined, "none"],
    [[], "none"],
    [["*"], "all"],
    [["mail", "*"], "all"],
    [["mail"], "choose"],
  ] as const)("%j is %s", (apps, mode) => {
    expect(appsModeOf(apps)).toBe(mode);
  });

  it("None stores an empty list, All my apps stores the star, Choose... stores the ids as listed", () => {
    expect(storedApps("none", "mail")).toEqual([]);
    expect(storedApps("all", "")).toEqual(["*"]);
    expect(storedApps("choose", "mail, gone-app")).toEqual(["mail", "gone-app"]);
  });

  it.each([[[]], [["*"]], [["mail", "gone-app"]]] as const)("%j survives a round trip", (apps) => {
    const stored = storedApps(appsModeOf(apps), idsText(apps));

    expect(stored).toEqual(apps);
  });

  it("picking a choice sets the text the typed box shows", () => {
    expect(appsTextFor("none", "mail")).toBe("");
    expect(appsTextFor("all", "mail")).toBe("*");
    expect(appsTextFor("choose", "*")).toBe("");
    expect(appsTextFor("choose", "mail, gone-app")).toBe("mail, gone-app");
  });

  it("ticking and unticking an app leaves the others, and an id that is not one of the user's apps is kept", () => {
    expect(toggleApp(["gone-app"], "mail", true)).toEqual(["gone-app", "mail"]);
    expect(toggleApp(["gone-app", "mail"], "mail", false)).toEqual(["gone-app"]);
    expect(keptAppIds(["mail", "gone-app", "*"], ["mail", "calendar"])).toEqual(["gone-app"]);
  });
});
