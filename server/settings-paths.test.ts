/**
 * server/settings-paths.test.ts — the Settings path text
 * (shared/settings-paths.ts) ends in headings the sections really draw, and
 * no source file in web/src, server or shared spells a stale Settings path by
 * hand. A hand-written path is how "Settings → Home" stayed on screen after
 * Settings had no Home. (The tab and section titles are compared in
 * web/src/lib/settings-paths.test.ts, next to the layout.)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SETTINGS_PATHS, SETTINGS_PATH_ADVANCED, SETTINGS_PATH_SECTIONS, SETTINGS_PATH_TABS } from "../shared/settings-paths.js";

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

/** JSX spells ">" and "&" as entities; neither replacement adds or removes a line break. */
const plainText = (text: string): string => text.replace(/[ \t]?&gt;[ \t]?/g, " > ").replace(/&amp;/g, "&");

/** True when the text after "Settings > " names a real tab and, if it goes on, a real part of that tab. */
function knownPlace(rest: string): boolean {
  const tab = SETTINGS_PATH_TABS.find((t) => rest.startsWith(t));
  if (!tab) return false;
  const after = rest.slice(tab.length);
  // The path stops at the tab ("Settings > Workspace first").
  if (!/^ (→|->|>) /.test(after)) return true;
  if (!after.startsWith(" > ")) return false;
  const second = after.slice(" > ".length);
  return [...SETTINGS_PATH_SECTIONS[tab]!, SETTINGS_PATH_ADVANCED].some((name) => second.startsWith(name));
}

/**
 * Hand-written Settings paths in a piece of source text: an arrow form, a
 * first part that is not a tab, or a second part that tab does not have. The
 * path may be split across lines; `line` is the 1-based line it starts on.
 */
function stalePaths(text: string): { hit: string; line: number }[] {
  const plain = plainText(text);
  const found: { hit: string; line: number }[] = [];
  for (const m of plain.matchAll(/\bSettings\s+(→|->|>)\s+([^"'`<{}]{0,60})/g)) {
    const rest = m[2]!.replace(/\s+/g, " ").trim();
    if (m[1] !== ">" || !knownPlace(rest)) found.push({ hit: m[0].replace(/\s+/g, " ").trim(), line: plain.slice(0, m.index).split("\n").length });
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
    "open Settings > Workspace → Folders",
    "in Settings > Workspace > Home",
    "in Settings > Assistant > Folders",
    "in Settings &gt; Home",
    "in Settings&gt; Workspace &gt; Home",
    "Open Settings &gt;\n          Home first",
    "Open Settings &gt; Workspace &gt;\n          Home first",
  ])("flags %j", (line) => {
    expect(stalePaths(line)).toHaveLength(1);
  });

  it.each([
    "Open Settings and pick a folder",
    "in Settings > Workspace > Folders",
    "in Settings > Workspace first",
    "in Settings > Look & devices > Advanced",
    "in Settings &gt; Tools &amp; connections &gt; Your AI",
    "in Settings&gt; Workspace &gt; Home and notes &gt; Digests",
    "Open Settings &gt;\n          Workspace &gt;\n          Folders first",
    "<Settings />",
    "Partial<Settings> = {}",
    "if (nSettings > limit) return;",
  ])("accepts %j", (line) => {
    expect(stalePaths(line)).toEqual([]);
  });

  it("stalePaths_pathSplitAcrossLines_reportsTheLineItStartsOn", () => {
    expect(stalePaths("first line\nOpen Settings &gt;\n  Home")).toEqual([{ hit: "Settings > Home", line: 2 }]);
  });
});

describe("Settings paths", () => {
  it.each([
    ["dailyBrief", "web/src/components/HomeSettingsSection.tsx", ">Daily brief</legend>"],
    ["calendar", "web/src/components/HomeSettingsSection.tsx", ">Work hours and calendar</legend>"],
    ["cliPanel", "web/src/components/HomeSettingsSection.tsx", ">Command panel</legend>"],
    ["digests", "web/src/components/HomeSettingsSection.tsx", ">Digests</legend>"],
    ["voice", "web/src/components/JarvisSettingsSection.tsx", ">Voice commands</h3>"],
    ["siteDecoder", "web/src/components/SlackerSettingsSection.tsx", ">Site Decoder</h3>"],
    ["skills", "web/src/components/SkillsSection.tsx", ">Skills</h3>"],
    ["agentClis", "web/src/pages/Settings.tsx", ">AI tools on this computer</h4>"],
    ["providersAndPrices", "web/src/pages/Settings.tsx", ">AI services and prices</h3>"],
  ] as const)("%s ends in a heading that the section draws", (key, file, heading) => {
    const last = SETTINGS_PATHS[key].split(" > ").at(-1)!;

    expect(heading).toContain(`>${last}</`);
    expect(fs.readFileSync(path.join(repo, file), "utf8")).toContain(heading);
  });

  it("no source file in web/src, server or shared spells a stale Settings path by hand", () => {
    const hits = ["web/src", "server", "shared"].flatMap((dir) =>
      sourceFiles(path.join(repo, dir)).flatMap((file) =>
        stalePaths(codeLines(fs.readFileSync(file, "utf8")).join("\n")).map(({ hit, line }) => `${path.relative(repo, file)}:${line}: ${hit}`),
      ),
    );

    expect(hits).toEqual([]);
  });
});
