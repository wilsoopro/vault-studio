/**
 * server/settings-paths.test.ts — the Settings path text
 * (shared/settings-paths.ts) ends in headings the sections really draw, and
 * no source file in web/src or server spells a Settings path by hand. A
 * hand-written path is how "Settings → Home" stayed on screen after Settings
 * had no Home. (The tab and section titles are compared in
 * web/src/lib/settings-paths.test.ts, next to the layout.)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SETTINGS_PATHS, SETTINGS_PATH_TABS } from "../shared/settings-paths.js";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : sourceFiles(full);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [full] : [];
  });
}

/** The file's lines with comments blanked, so only code and on-screen text are checked. */
function codeLines(text: string): string[] {
  // A block comment starts a line or follows a space or a brace; "/*" inside a glob string does not count.
  const noBlocks = text.replace(/(^|[\s{(])\/\*[\s\S]*?\*\//gm, (block) => block.replace(/[^\n]/g, " "));
  return noBlocks.split("\n").map((line) => line.replace(/(^|\s)\/\/.*$/, ""));
}

/** Hand-written Settings paths on one line: an arrow form, or a first part that is not a tab. */
function stalePaths(line: string): string[] {
  const found: string[] = [];
  for (const m of line.matchAll(/\bSettings (→|->|>) ([^"'`<{}]{0,40})/g)) {
    const arrow = m[1]!;
    const rest = m[2]!;
    if (arrow !== ">" || !SETTINGS_PATH_TABS.some((tab) => rest.startsWith(tab))) found.push(m[0].trim());
  }
  return found;
}

describe("stalePaths", () => {
  it.each([
    "Set it in Settings → Home first",
    "Set it in Settings > Home first",
    "Add it in Settings → MCP",
    "Add it in Settings > MCP",
    "(Settings → Providers)",
    "(Settings > Providers)",
    "Add a folder in Settings -> Folders first",
    "Add a folder in Settings > Folders first",
    "open Settings → Workspace → Folders",
  ])("flags %j", (line) => {
    expect(stalePaths(line)).toHaveLength(1);
  });

  it.each(["Open Settings and pick a folder", "in Settings > Workspace > Folders", "<Settings />", "if (nSettings > limit) return;"])("accepts %j", (line) => {
    expect(stalePaths(line)).toEqual([]);
  });
});

describe("Settings paths", () => {
  it.each([
    ["dailyBrief", "web/src/components/HomeSettingsSection.tsx", ">Daily brief</legend>"],
    ["calendar", "web/src/components/HomeSettingsSection.tsx", ">Work hours and calendar</legend>"],
    ["cliPanel", "web/src/components/HomeSettingsSection.tsx", ">CLI panel</legend>"],
    ["digests", "web/src/components/HomeSettingsSection.tsx", ">Digests</legend>"],
    ["voice", "web/src/components/JarvisSettingsSection.tsx", ">Voice commands</h3>"],
    ["siteDecoder", "web/src/components/SlackerSettingsSection.tsx", ">Site Decoder</h3>"],
    ["skills", "web/src/components/SkillsSection.tsx", ">Skills</h3>"],
    ["agentClis", "web/src/pages/Settings.tsx", ">Agent CLIs</h4>"],
    ["providersAndPrices", "web/src/pages/Settings.tsx", ">Providers and prices</h3>"],
  ] as const)("%s ends in a heading that the section draws", (key, file, heading) => {
    const last = SETTINGS_PATHS[key].split(" > ").at(-1)!;

    expect(heading).toContain(`>${last}</`);
    expect(fs.readFileSync(path.join(repo, file), "utf8")).toContain(heading);
  });

  it("no source file in web/src or server spells a Settings path by hand", () => {
    const hits = ["web/src", "server"].flatMap((dir) =>
      sourceFiles(path.join(repo, dir)).flatMap((file) =>
        codeLines(fs.readFileSync(file, "utf8")).flatMap((line, i) => stalePaths(line).map((hit) => `${path.relative(repo, file)}:${i + 1}: ${hit}`)),
      ),
    );

    expect(hits).toEqual([]);
  });
});
