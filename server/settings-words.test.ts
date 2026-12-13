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
  { file: "components/SectionIntro.tsx" },
  // The setup's rows, lines and causes, shared with the server.
  { file: "../../shared/slacker-setup.ts" },
  { file: "../../shared/slacker-names.ts" },
  { file: "../../shared/settings-paths.ts" },
  { file: "../../shared/bedrock.ts" },
  { file: "../../shared/mcp-known.ts" },
  // The safety levels' names and help lines (drawn in Basics by SafetyLevel.tsx).
  // What an agent CLI is told per level is shown in chat, not in Settings.
  { file: "lib/approval-modes.ts", advanced: ["cliChatPermissions", "CLI_CHAT_PERMISSIONS"] },
];

/**
 * Settings sources that are NOT scanned, each with the reason. Every
 * component pages/Settings.tsx imports, and every component, page or shared/
 * file a scanned file imports values from, must be in BASICS_FILES or here,
 * so a new section or word file cannot be left out by accident.
 */
const UNSCANNED_FILES: readonly { file: string; reason: string }[] = [
  { file: "components/SkillsSection.tsx", reason: "drawn only under Tools & connections > Advanced (imported skills, for people who write them)" },
  { file: "components/DataSettingsSection.tsx", reason: "drawn only under Workspace > Advanced (how long data is kept, where it is stored)" },
  { file: "components/JarvisSettingsSection.tsx", reason: "drawn only under Assistant > Advanced (voice, hotkey, imported actions)" },
  { file: "components/UpdateSection.tsx", reason: "drawn only under Look & devices > Advanced (update source and version details)" },
  { file: "components/CliEngineRow.tsx", reason: "drawn only by CliToolsSection, under Tools & connections > Advanced (agent CLI rows)" },
  { file: "components/ToolsBoard.tsx", reason: "drawn only under Tools & connections > Advanced (the board of every tool)" },
  { file: "components/cards.tsx", reason: "chat cards; Settings uses only the command sandbox note, under Advanced" },
  { file: "components/ops.tsx", reason: "the shared confirm dialog: it has no words of its own, each caller passes them" },
  { file: "components/useSettingsSave.ts", reason: "a hook: nothing is drawn" },
  { file: "components/useSettingsFocus.ts", reason: "a hook: nothing is drawn" },
  { file: "components/useSetupFacts.ts", reason: "a hook: nothing is drawn" },
  { file: "../../shared/cli-engines.ts", reason: "Settings reads one setting's name from it, in a provider card under Tools & connections > Advanced" },
  { file: "../../shared/types.ts", reason: "types, schemas and ids: the scanned files read the default agent's name and the run's stage ids only" },
];

/** Attributes whose value is never read by a person. */
const SILENT_ATTRS = new Set(["className", "style", "id", "type", "role", "htmlFor", "key", "name", "rel", "target", "autoComplete", "inputMode", "list", "href", "accept", "value", "tone", "scope", "kind"]);

/** Props and object keys whose text a person reads, even when it is one word. */
const SHOWN_NAMES = new Set(["label", "placeholder", "title", "summary", "help", "hint", "aria-label", "confirmLabel", "cancelLabel", "alt", "legend", "heading", "text", "line", "note", "description"]);

interface Found {
  text: string;
  line: number;
}

const isSummary = (node: ts.Node): boolean => ts.isJsxElement(node) && node.openingElement.tagName.getText() === "summary";

/** The string literal of a label-like JSX prop (`label="Provider"`) or object key (`label: "Provider"`), if `node` is one. */
function shownLiteral(node: ts.Node): ts.StringLiteralLike | undefined {
  if (ts.isJsxAttribute(node) && SHOWN_NAMES.has(node.name.getText())) {
    const init = node.initializer;
    if (init && ts.isStringLiteral(init)) return init;
    if (init && ts.isJsxExpression(init) && init.expression && ts.isStringLiteralLike(init.expression)) return init.expression;
  }
  if (ts.isPropertyAssignment(node) && SHOWN_NAMES.has(node.name.getText()) && ts.isStringLiteralLike(node.initializer)) return node.initializer;
  return undefined;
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
  return readSource(entry, full, fs.readFileSync(full, "utf8"));
}

/** The same, for source text given directly (the scan's own tests use small samples). */
function readSource(entry: Pick<BasicsFile, "advanced">, full: string, text: string): { words: Found[]; help: Found[] } {
  const src = ts.createSourceFile(full, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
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
      if (hasAttr(open, "data-words", "advanced")) {
        // A fold drawn by a component: its `summary` prop is the visible part.
        for (const p of open.attributes.properties) {
          const summary = ts.isJsxAttribute(p) && attrName(p) === "summary" ? shownLiteral(p) : undefined;
          if (summary) add(summary, summary.text);
        }
        return;
      }
      // A fold's body is Advanced, but its <summary> is on screen before the
      // fold is opened, so the summary is read as Basics.
      if (tag === "details") {
        if (ts.isJsxElement(node)) for (const child of node.children) if (isSummary(child)) visit(child);
        return;
      }
      if (ts.isJsxElement(node) && (tag === "Help" || hasAttr(open, "data-help"))) {
        const text = clean(node.children.map((c) => (ts.isJsxText(c) ? c.text : ts.isJsxExpression(c) && c.expression && ts.isStringLiteralLike(c.expression) ? c.expression.text : "")).join(" "));
        if (text) help.push({ text, line: lineOf(node) });
      }
    }
    if (ts.isJsxAttribute(node) && (SILENT_ATTRS.has(attrName(node)) || attrName(node).startsWith("data-"))) return;
    // A label, a placeholder or a button's words may be ONE word ("Provider", "Token"):
    // read it wherever the prop or key says a person reads it.
    const shown = shownLiteral(node);
    if (shown && !shown.text.includes(" ")) add(shown, shown.text);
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

const stemOf = (file: string): string => path.posix.normalize(file).replace(/\.tsx?$/, "");

/**
 * The local modules a source file imports values from, as paths relative to
 * web/src with no extension. A type-only import brings no words.
 */
function valueImports(file: string): string[] {
  const full = path.join(web, file);
  const src = ts.createSourceFile(full, fs.readFileSync(full, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  return src.statements
    .filter(ts.isImportDeclaration)
    .filter((d) => !d.importClause?.isTypeOnly)
    .map((d) => (d.moduleSpecifier as ts.StringLiteral).text)
    .flatMap((spec) => {
      if (spec.startsWith("@shared/")) return [`../../shared/${spec.slice("@shared/".length)}`];
      return spec.startsWith(".") ? [path.posix.normalize(path.posix.join(path.posix.dirname(file), spec))] : [];
    });
}

/** A module whose strings can reach the screen: a component, a page, or a file under shared/. */
const drawsWords = (stem: string): boolean => /^(components|pages|\.\.\/\.\.\/shared)\//.test(stem);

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

  it("every component the Settings page imports is scanned, or listed as not scanned with a reason", () => {
    const full = path.join(web, "pages", "Settings.tsx");
    const src = ts.createSourceFile(full, fs.readFileSync(full, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const imported = src.statements
      .filter(ts.isImportDeclaration)
      .map((d) => (d.moduleSpecifier as ts.StringLiteral).text)
      .filter((spec) => spec.startsWith("../components/") || spec === "./McpSettings")
      .map((spec) => path.posix.normalize(path.posix.join("pages", spec)));
    const known = [...BASICS_FILES.map((f) => f.file), ...UNSCANNED_FILES.map((f) => f.file)];
    const missing = imported.filter((stem) => !known.some((file) => file.replace(/\.tsx?$/, "") === stem));

    expect(imported.length).toBeGreaterThanOrEqual(15);
    expect(missing).toEqual([]);
    for (const f of UNSCANNED_FILES) {
      expect(fs.existsSync(path.join(web, f.file)), f.file).toBe(true);
      expect(f.reason.length, f.file).toBeGreaterThan(20);
      expect(BASICS_FILES.some((b) => b.file === f.file), f.file).toBe(false);
    }
  });

  it("every component and shared file a scanned file draws from is scanned too, or listed as not scanned with a reason", () => {
    const known = new Set([...BASICS_FILES, ...UNSCANNED_FILES].map((f) => stemOf(f.file)));
    const drawn = BASICS_FILES.flatMap((f) => valueImports(f.file).filter(drawsWords).map((stem) => ({ from: f.file, stem })));
    const missing = drawn.filter((d) => !known.has(d.stem)).map((d) => `${d.from} imports ${d.stem}`);

    // The walk really finds nested components and shared files (a changed import style would pass an empty list).
    expect(drawn.some((d) => d.from === "components/SlackerSettingsSection.tsx" && d.stem === "components/SiteDecoderSetup")).toBe(true);
    expect(drawn.some((d) => d.stem === "../../shared/slacker-setup")).toBe(true);
    expect(missing).toEqual([]);
  });

  it("a fold's summary and a one-word label are read; the fold's body is not", () => {
    const home = read({ file: "components/HomeSettingsSection.tsx" }).words.map((w) => w.text);
    const sample = [
      "const ROWS = [{ id: 'row-one', label: 'Provider' }];",
      "export function Sample() {",
      "  return (",
      "    <div className='Endpoint' data-testid='shell'>",
      "      <Field label='Token' placeholder='JSON' />",
      "      <details><summary>Edit the MCP list</summary><p>Hidden worktree words</p></details>",
      "      <Fold data-words='advanced' summary='Type a model ID instead' label='Sandbox' />",
      "    </div>",
      "  );",
      "}",
    ].join("\n");
    const words = readSource({}, "sample.tsx", sample).words.map((w) => w.text);

    // The More fold's summary is on screen before the fold is opened; its body is not.
    expect(home.some((t) => t.startsWith("More: daily brief"))).toBe(true);
    expect(home.some((t) => t.includes("Mail app ID"))).toBe(false);
    // One word, no space: read because the prop or key says a person reads it.
    // Summaries are read; a fold's body, a class, a test id and an id are not.
    expect(words.sort()).toEqual(["Edit the MCP list", "JSON", "Provider", "Token", "Type a model ID instead"]);
    expect(words.flatMap(jargonIn).sort()).toEqual(["JSON", "MCP", "model ID", "provider", "token"]);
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
