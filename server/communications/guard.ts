/**
 * server/communications/guard.ts — which MCP tools the inbox may call.
 *
 * Security decision: a stricter allowlist than the Morning brief's. The
 * server's `readOnlyHint` is an annotation written by the MCP server's
 * author; it can say "read only" for a tool that posts. So:
 *  - a write/send/change verb ANYWHERE in the tool name refuses the tool,
 *    regardless of readOnlyHint (true included);
 *  - readOnlyHint === false refuses it;
 *  - the first word must be a read word (list/get/search/read/fetch/find/
 *    query/history), so an unusual name is refused even with the hint.
 * Fixed arguments are bounded and may not carry keys that suggest a write.
 */
import { isReadOnlyMailTool, normaliseToolName, toolPart } from "../approval/outbound.js";

/** Extra verbs, beyond approval/outbound.ts, that change or act in chat/mail systems. */
const EXTRA_DENY_FRAGMENTS: readonly string[] = [
  "react",
  "join",
  "leave",
  "kick",
  "ban",
  "mute",
  "pin",
  "star",
  "schedule",
  "snooze",
  "execute",
  "invoke",
  "complete",
  "start",
  "stop",
  "cancel",
  "call",
  "open",
  "close",
  "enable",
  "disable",
  "install",
  "grant",
  "revoke",
  "share",
  "export",
  "import",
  "sync",
  "rule",
];
const FIRST_WORD_RE = /^(list|get|search|read|fetch|find|query|history)$/;

function firstWord(name: string): string {
  return (
    name
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .split(/[\s_.\-/:]+/)
      .filter(Boolean)[0]
      ?.toLowerCase() ?? ""
  );
}

/** Why `tool` may not be called by the inbox, or null. */
export function commToolProblem(tool: string, readOnlyHint: boolean | undefined): string | null {
  const part = toolPart(tool);
  const norm = normaliseToolName(part);
  const bad = EXTRA_DENY_FRAGMENTS.find((f) => norm.includes(f));
  if (bad) return `tool "${tool}" has a verb that acts or changes something ("${bad}"); the inbox only reads`;
  if (!FIRST_WORD_RE.test(firstWord(part))) return `tool "${tool}" does not start with a read word (list_, get_, search_, read_, fetch_, find_, query_, history_)`;
  if (!isReadOnlyMailTool(tool, readOnlyHint)) return `tool "${tool}" is not a read tool (a write verb in its name, or the server marks it not read-only)`;
  return null;
}

const BAD_ARG_KEY_RE = /(send|post|reply|delete|remove|write|create|update|react|forward|invite|body|text|message|content|draft)/i;
const OK_FILTER_KEY_RE = /^(query|q|search|filter|folder|channel|channel_id|mailbox)$/i;
const MAX_DEPTH = 4;
const MAX_KEYS = 100;
/** The only names accepted for the page-size argument. */
const LIMIT_ARG_RE = /^(limit|top|count|max|max_?results|page_?size|per_?page|take|size)$/i;

function keyProblem(k: string): string | null {
  return BAD_ARG_KEY_RE.test(k) && !OK_FILTER_KEY_RE.test(k) ? `argument "${k}" looks like content to write; the inbox passes only read filters` : null;
}

/** Why the page-size argument name is unacceptable, or null (undefined is fine). */
export function commLimitArgProblem(name: string | undefined): string | null {
  if (name === undefined) return null;
  if (!LIMIT_ARG_RE.test(name)) return `limitArg "${name}" is not a page-size name (limit, top, count, max_results, page_size, per_page, take, size)`;
  return keyProblem(name);
}

/** Why fixed args are unacceptable, or null. Checks every nested key (depth <= 4, <= 100 keys) and the 4 KB size. */
export function commArgsProblem(args: Record<string, unknown>): string | null {
  let json: string;
  try {
    json = JSON.stringify(args);
  } catch {
    return "args are not JSON";
  }
  if (json.length > 4096) return "args are larger than 4096 bytes";
  let keys = 0;
  const walk = (v: unknown, depth: number): string | null => {
    if (typeof v !== "object" || v === null) return null;
    if (depth > MAX_DEPTH) return `args are nested deeper than ${MAX_DEPTH} levels`;
    if (Array.isArray(v)) {
      for (const x of v) {
        const p = walk(x, depth + 1);
        if (p) return p;
      }
      return null;
    }
    for (const [k, x] of Object.entries(v)) {
      if (++keys > MAX_KEYS) return `args have more than ${MAX_KEYS} keys`;
      const p = keyProblem(k) ?? walk(x, depth + 1);
      if (p) return p;
    }
    return null;
  };
  return walk(args, 1);
}
