/**
 * web/src/lib/settings-paths.test.ts — the Settings path text
 * (shared/settings-paths.ts) uses the tab and section titles of the Settings
 * layout. server/settings-paths.test.ts checks the headings and scans the
 * source for hand-written paths.
 */
import { describe, expect, it } from "vitest";
import { SETTINGS_PATHS, SETTINGS_PATH_SECTIONS, SETTINGS_PATH_TABS } from "@shared/settings-paths";
import { SETTINGS_TABS, focusPlace } from "./settings-layout";

describe("Settings paths", () => {
  it("use the four tab titles of the Settings layout", () => {
    expect(SETTINGS_PATH_TABS).toEqual(SETTINGS_TABS.map((t) => t.title));
  });

  it("list each tab's section titles as the Settings layout has them", () => {
    expect(SETTINGS_PATH_SECTIONS).toEqual(Object.fromEntries(SETTINGS_TABS.map((t) => [t.title, t.sections.map((s) => s.title)])));
  });

  it.each([
    ["ai", "tools", "ai"],
    ["apps", "tools", "apps"],
    ["folders", "workspace", "folders"],
    ["notes", "workspace", "notes"],
  ] as const)("%s is the tab title, then the section title", (key, tabId, sectionId) => {
    const tab = SETTINGS_TABS.find((t) => t.id === tabId)!;
    const section = tab.sections.find((s) => s.id === sectionId)!;

    expect(SETTINGS_PATHS[key]).toBe(`Settings > ${tab.title} > ${section.title}`);
  });

  it("the Voice commands path is where its Settings focus opens", () => {
    expect(focusPlace("voice")).toEqual({ tab: "assistant", advanced: true });
    expect(SETTINGS_PATHS.voice).toBe("Settings > Assistant > Advanced > Voice commands");
  });

  it("the Apps focus opens the Apps section with no fold", () => {
    expect(focusPlace("apps")).toEqual({ tab: "tools", section: "apps", advanced: false });
  });
});
