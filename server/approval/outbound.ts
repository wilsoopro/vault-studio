/**
 * server/approval/outbound.ts — which tools SEND something to other people,
 * and which tools may read mail unattended (wave 2, #3).
 *
 * Security decision: sending a message, a mail or a post cannot be undone,
 * and it is the one thing an injected instruction most wants to do. So a
 * sending tool ALWAYS needs a human approval card in Vault Studio's own
 * approval engine: in every approval mode, with a YOLO grant active, and even
 * after "Approve for session" (each send gets its own card). Unattended runs
 * (automations) have no human, so there a sending tool is always auto-denied.
 *
 * Review MAJOR 5: the test is a SUBSTRING match over the NORMALISED tool part
 * of the name (lower-case, every separator removed), so `sendmessage`,
 * `Send-Mail`, `chat.postMessage` and `conversations_add_message` are all
 * caught. It deliberately errs towards asking: a read whose name merely
 * contains a send word (`get_posts`, `resend_report`) also asks. A false
 * positive costs one click; a false negative could cost a sent message.
 *
 * What this does NOT cover (documented in the README): a tool whose name has
 * none of these words, and tools an agent-CLI provider runs itself under its
 * own permission mode (those never reach this engine).
 */

/**
 * Fragments that, anywhere in a normalised tool name, mean it sends. Compound
 * verbs ("createmessage") cover tools named after the thing they create.
 */
export const SEND_FRAGMENTS: readonly string[] = [
  "send",
  "post",
  "reply",
  "respond",
  "forward",
  "notify",
  "publish",
  "broadcast",
  "createmessage",
  "addmessage",
  "writemessage",
  "submitmessage",
  "createcomment",
  "addcomment",
  "invite",
  "tweet",
];

/** The tool part of a registry name: `mcp__<server>__<tool>` → `<tool>`; others unchanged. */
export function toolPart(name: string): string {
  if (!name.startsWith("mcp__")) return name;
  const rest = name.slice("mcp__".length);
  const cut = rest.indexOf("__");
  return cut > 0 ? rest.slice(cut + 2) : rest;
}

/** Lower-case with every separator (space _ . - / :) removed. */
export function normaliseToolName(name: string): string {
  return name.toLowerCase().replace(/[\s_.\-/:]+/g, "");
}

/**
 * True when `name` (a registry tool name) sends something. For an MCP tool
 * only the tool part is inspected, so a server called "post-office" does not
 * make its read tools outbound. `extra` are exact registry names that count
 * as outbound regardless (configured send targets).
 */
export function isOutboundTool(name: string, extra: readonly string[] = []): boolean {
  if (extra.includes(name)) return true;
  const norm = normaliseToolName(toolPart(name));
  return SEND_FRAGMENTS.some((f) => norm.includes(f));
}

/** Fragments that mean a tool CHANGES something (on top of the send fragments). */
const WRITE_FRAGMENTS: readonly string[] = [
  ...SEND_FRAGMENTS,
  "delete",
  "remove",
  "trash",
  "purge",
  "move",
  "mark",
  "flag",
  "archive",
  "create",
  "update",
  "write",
  "modify",
  "edit",
  "patch",
  "insert",
  "upload",
  "draft",
  "rename",
  "label",
  "unsubscribe",
  "subscribe",
  "accept",
  "decline",
  "approve",
  "assign",
  "save",
  "store",
  "clear",
  "reset",
  "copy",
];
/** Short write verbs matched as whole words only (as substrings they hit "address", "settings"). */
const WRITE_WORDS: ReadonlySet<string> = new Set(["add", "set", "put", "tag", "mv", "rm", "del", "do", "run", "exec"]);
/** A read tool name starts with one of these words. */
const READ_PREFIX_RE = /^(list|get|search|read|fetch|find|query)$/;
/**
 * Some Outlook MCP servers name reads `email_<verb>` (`email_inbox`, `email_search`)
 * and does not set readOnlyHint. The second word must itself be a read word,
 * or one of these nouns. A write (`email_send`, `email_folder_manage`) still
 * fails the write-verb check above, or fails this second-word check.
 */
const EMAIL_READ_SECOND = /^(inbox|folders|attachments|contacts|categories)$/;
/**
 * The same server names calendar reads `calendar_<verb>` (`calendar_view`,
 * `calendar_search`, `calendar_availability`). `calendar_meeting` and
 * `calendar_room_booking` create or change things and stay refused.
 */
const CALENDAR_READ_SECOND = /^(view|search|availability)$/;

/** Split a name into lower-case words on separators and camelCase. */
function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_.\-/:]+/)
    .map((w) => w.toLowerCase())
    .filter((w) => w.length > 0);
}

/**
 * Review MAJOR 3: may the Morning brief call this tool UNATTENDED as its mail
 * read? An ALLOWLIST, never a denylist:
 *  - the tool must not carry a write verb anywhere in its name (substring
 *    for long verbs, whole word for short ones) — this wins over everything;
 *  - and either the server marked it `readOnlyHint: true`, or its first word
 *    is list / get / search / read / fetch / find / query.
 * `readOnlyHint: false` is an explicit "this writes" and is refused.
 */
export function isReadOnlyMailTool(tool: string, readOnlyHint: boolean | undefined): boolean {
  const part = toolPart(tool);
  const norm = normaliseToolName(part);
  const w = words(part);
  if (WRITE_FRAGMENTS.some((f) => norm.includes(f)) || w.some((x) => WRITE_WORDS.has(x))) return false;
  if (readOnlyHint === false) return false;
  if (readOnlyHint === true) return true;
  if (w.length >= 2 && w[0] === "email" && (READ_PREFIX_RE.test(w[1]!) || EMAIL_READ_SECOND.test(w[1]!))) return true;
  if (w.length === 2 && w[0] === "calendar" && (READ_PREFIX_RE.test(w[1]!) || CALENDAR_READ_SECOND.test(w[1]!))) return true;
  // Some Slack servers name their message search the bare word `search`.
  if (w.length === 1 && w[0] === "search") return true;
  return w.length >= 2 && READ_PREFIX_RE.test(w[0]!);
}
