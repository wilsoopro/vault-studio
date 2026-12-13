/**
 * shared/settings-words.ts — the rule the Settings words are tested against.
 *
 * The reader is a team leader who does not code. Basics (what Settings shows
 * before a fold is opened) must not use a word in SETTINGS_JARGON. A fold may
 * use one, with a plain gloss the first time. server/settings-words.test.ts
 * scans the Settings sources with this list; web/src/lib/settings-words.test.ts
 * checks the words that come from constants.
 */

/** Words the Basics screens must not show. Matched as whole words, any case. */
export const SETTINGS_JARGON: readonly string[] = [
  "CLI",
  "MCP",
  "stdio",
  "path",
  "argument",
  "arguments",
  "environment variable",
  "model ID",
  "token",
  "tokens",
  "JSON",
  "shell",
  "sandbox",
  "repo",
  "repos",
  "worktree",
  "endpoint",
  "API",
  "provider",
  "providers",
  "agent spec",
  "system prompt",
  "allowlist",
];

/** A phrase that holds a jargon word and may still show in Basics, with the reason. */
export interface JargonException {
  phrase: string;
  reason: string;
}

export const SETTINGS_JARGON_EXCEPTIONS: readonly JargonException[] = [
  { phrase: "AWS CLI", reason: "the product's own name; the line around it says it is a free program from AWS" },
  { phrase: "Kiro CLI", reason: "a product name" },
  { phrase: "Codex CLI", reason: "a product name" },
  { phrase: "Antigravity CLI", reason: "a product name" },
  { phrase: "Bedrock API key", reason: "AWS's own name for this kind of key" },
  { phrase: "Bedrock, API keys", reason: "the name of the page in the AWS console the user is sent to, said with the menu it is under" },
  { phrase: "Session token", reason: "AWS's own name for the field, shown next to the two keys it belongs to" },
];

/** The jargon words in `text`, after the allowed phrases are taken out. */
export function jargonIn(text: string): string[] {
  let rest = text;
  for (const e of SETTINGS_JARGON_EXCEPTIONS) rest = rest.split(e.phrase).join(" ");
  // A word after a dot is part of a name (props.path, config.json), not a word on its own.
  return SETTINGS_JARGON.filter((w) => new RegExp(`(^|[^A-Za-z0-9_$.])${w.replace(/ /g, "\\s+")}($|[^A-Za-z0-9_])`, "i").test(rest));
}

/** A help line is one line of this many words at most. */
export const SETTINGS_HELP_MAX_WORDS = 12;

export const wordCount = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;
