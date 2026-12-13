/**
 * server/settings-words.test.ts — the words a non-technical reader sees in
 * Settings before any fold is opened (Basics).
 *
 * The Settings sources are parsed (not rendered), so every string a screen can
 * show is checked, including error lines and states no fixture reaches:
 *  - no Basics string uses a word from SETTINGS_JARGON (shared/settings-words.ts);
 *  - every help line (`data-help`, or the <Help> element) is 12 words or fewer.
 * A fold (<details>), an element marked data-words="advanced", and the
 * functions listed per file below are Advanced: technical words may show there.
 * The Site Decoder setup section, its file picker and the Site Decoder page are
 * held to the same two rules.
 * (It lives with the server tests, next to settings-paths.test.ts, because it
 * reads source files; web/src/lib/settings-words.test.ts checks the words
 * that come from constants.)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { SETTINGS_HELP_MAX_WORDS, SETTINGS_JARGON, SETTINGS_JARGON_EXCEPTIONS, jargonIn, wordCount } from "../shared/settings-words.js";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "web", "src");

/** A Settings source file, and the named functions and constants in it that only draw Advanced. */
interface BasicsFile {
  file: string;
  advanced?: readonly string[];
}

const BASICS_FILES: readonly BasicsFile[] = [
  { file: "lib/settings-layout.ts" },
  { file: "lib/settings-words.ts" },
  { file: "components/SettingsChrome.tsx" },
  {
    file: "pages/Settings.tsx",
    // Provider cards, prices and the agent CLI rows sit under Tools & connections > Advanced.
    advanced: ["CliToolsSection", "PluginPanelHost", "doTest", "askChatTest", "runChatTest", "importPricesFile", "loadBundledPrices", "refreshAwsLogin", "BEDROCK_FIELDS", "CLI_CHOICES"],
  },
  // Which model?: friendly names; the typed model box is in a fold.
  { file: "components/DefaultModelField.tsx" },
  { file: "lib/default-model.ts" },
  // The agent form's tool and app choices; the typed lists are in folds.
  { file: "components/AgentAccess.tsx" },
  { file: "lib/agent-access.ts" },
  // The code projects list is drawn under Workspace > Advanced.
  { file: "components/FoldersSection.tsx", advanced: ["CodeProjectsSection"] },
  { file: "components/FolderPicker.tsx" },
  { file: "components/HomeSettingsSection.tsx" },
  // The "No limits" tick is under Assistant > Advanced.
  { file: "components/SafetyLevel.tsx", advanced: ["SafetyYoloView"] },
  { file: "components/BedrockSignInCard.tsx" },
  { file: "components/CliSignInRows.tsx" },
  { file: "components/McpConnect.tsx" },
  { file: "components/McpImportList.tsx" },
  // The by-hand form and a preset's technical details open from a fold.
  { file: "pages/McpSettings.tsx", advanced: ["ServerForm", "ValueRows", "PresetDetails", "AdvancedFold"] },
  { file: "components/ThemePicker.tsx" },
  { file: "components/PhonePairSection.tsx" },
  { file: "components/PhonePair.tsx" },
  { file: "components/PairedDevices.tsx" },
  // Site Decoder: its setup section, the file picker it opens, and its page.
  // The typed-in boxes and the less common settings open from folds.
  { file: "components/SlackerSettingsSection.tsx" },
  { file: "components/SiteDecoderSetup.tsx", advanced: ["TypeItIn", "AdvancedFold"] },
  { file: "components/FilePicker.tsx" },
  { file: "pages/Slacker.tsx" },
];

/** Attributes whose value is never read by a person. */
const SILENT_ATTRS = new Set(["className", "style", "id", "type", "role", "htmlFor", "key", "name", "rel", "target", "autoComplete", "inputMode", "list", "href", "accept", "value", "tone", "scope", "kind"]);

interface Found {
  text: string;
  line: number;
}

const attrName = (node: ts.JsxAttribute): string => node.name.getText();

function hasAttr(el: ts.JsxOpeningLikeElement, name: string, value?: string): boolean {
  return el.attributes.properties.some((p) => {
    if (!ts.isJsxAttribute(p) || attrName(p) !== name) return false;
    return value === undefined || (p.initializer !== undefined && ts.isStringLiteral(p.initializer) && p.initializer.text === value);
  });
}

function declaredName(node: ts.Node): string | undefined {
  if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name && ts.isIdentifier(node.name)) return node.name.text;
  return undefined;
}

/** Every string a person can read in a file, split into Basics words and help lines. */
function read(entry: BasicsFile): { words: Found[]; help: Found[] } {
  const full = path.join(web, entry.file);
  const src = ts.createSourceFile(full, fs.readFileSync(full, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const words: Found[] = [];
  const help: Found[] = [];
  const lineOf = (n: ts.Node): number => src.getLineAndCharacterOfPosition(n.getStart()).line + 1;
  const clean = (s: string): string => s.replace(/\s+/g, " ").trim();
  const add = (n: ts.Node, raw: string): void => {
    const text = clean(raw);
    if (/[A-Za-z]{2}/.test(text)) words.push({ text, line: lineOf(n) });
  };

  function visit(node: ts.Node): void {
    const name = declaredName(node);
    if (name && entry.advanced?.includes(name)) return;
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const open = ts.isJsxElement(node) ? node.openingElement : node;
      const tag = open.tagName.getText();
      if (tag === "details" || hasAttr(open, "data-words", "advanced")) return;
      if (ts.isJsxElement(node) && (tag === "Help" || hasAttr(open, "data-help"))) {
        const text = clean(node.children.map((c) => (ts.isJsxText(c) ? c.text : ts.isJsxExpression(c) && c.expression && ts.isStringLiteralLike(c.expression) ? c.expression.text : "")).join(" "));
        if (text) help.push({ text, line: lineOf(node) });
      }
    }
    if (ts.isJsxAttribute(node) && (SILENT_ATTRS.has(attrName(node)) || attrName(node).startsWith("data-"))) return;
    if (ts.isJsxText(node)) add(node, node.text);
    // A sentence, a label or a placeholder has a space; an id, a class or a test id does not.
    else if (ts.isStringLiteralLike(node) && node.text.includes(" ")) add(node, node.text);
    else if (ts.isTemplateExpression(node)) {
      const parts = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)];
      // Same rule for a template: `mcp-app-${id}` is a test id, `Added ${n} apps.` is a sentence.
      if (parts.some((p) => p.includes(" "))) add(node, parts.join(" … "));
    }
    ts.forEachChild(node, visit);
  }
  visit(src);
  return { words, help };
}

describe("jargonIn", () => {
  it.each([
    ["Type the full path to the program", ["path"]],
    ["MCP server ID", ["MCP"]],
    ["Paste the JSON here", ["JSON"]],
    ["Pick a provider, then a model ID", ["model ID", "provider"]],
    ["Environment  variable", ["environment variable"]],
  ] as const)("finds the jargon in %j", (text, hits) => {
    expect(jargonIn(text)).toEqual(hits);
  });

  it.each(["Choose a folder", "Which apps may it use?", "Install the AWS CLI", "Paste a Bedrock API key", "A footpath, a repository, a tokenised word", "props.path"])(
    "accepts %j",
    (text) => {
      expect(jargonIn(text)).toEqual([]);
    },
  );

  it("every allowed phrase holds a jargon word and gives its reason", () => {
    for (const e of SETTINGS_JARGON_EXCEPTIONS) {
      expect(e.reason.length, e.phrase).toBeGreaterThan(10);
      expect(SETTINGS_JARGON.some((w) => e.phrase.toLowerCase().includes(w.toLowerCase())), e.phrase).toBe(true);
    }
  });
});

describe("Settings Basics words", () => {
  it.each(BASICS_FILES.map((f) => [f.file, f] as const))("%s shows no jargon before a fold is opened", (_file, entry) => {
    const hits = read(entry).words.flatMap((w) => jargonIn(w.text).map((j) => `${entry.file}:${w.line}: "${j}" in: ${w.text}`));

    expect(hits).toEqual([]);
  });

  it("every help line is 12 words or fewer", () => {
    const lines = BASICS_FILES.flatMap((f) => read(f).help.map((h) => ({ ...h, file: f.file })));
    const long = lines.filter((h) => wordCount(h.text) > SETTINGS_HELP_MAX_WORDS).map((h) => `${h.file}:${h.line}: ${h.text}`);

    // The scan really finds the help lines (a renamed marker would pass an empty list).
    expect(lines.length).toBeGreaterThanOrEqual(15);
    expect(long).toEqual([]);
  });

  it("the scan reads a fold as Advanced and a listed function as Advanced", () => {
    const folders = read({ file: "components/FoldersSection.tsx", advanced: ["CodeProjectsSection"] }).words.map((w) => w.text);
    const home = read({ file: "components/HomeSettingsSection.tsx" }).words.map((w) => w.text);

    // In Basics.
    expect(folders).toContain("Folders your AI can use");
    // Drawn under Advanced by a listed function: not read.
    expect(folders.some((t) => t.includes("tracked with git"))).toBe(false);
    // Inside the More fold: not read.
    expect(home.some((t) => t.includes("Mail app ID"))).toBe(false);
  });
});
