/**
 * shared/communications.ts — types and config schema for the read-only
 * communications inbox (Phase C): email, Slack and Teams read through an
 * ENABLED MCP server and one configured read tool per source.
 *
 * Reading never sends, replies, reacts, joins, labels or changes a remote
 * rule. A draft is a local record. The one way out is the optional email
 * outbox (CommOutbox): a draft goes to ONE configured send tool, and only
 * after a human approves the exact message on an approval card.
 */
import { z } from "zod/v3";
import type { ToolCall } from "./types.js";

export const COMM_SOURCE_KINDS = ["email", "slack", "teams"] as const;
export type CommSourceKind = (typeof COMM_SOURCE_KINDS)[number];

const serverId = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/, "an MCP server id");
const toolName = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/, "an MCP tool name");
const argName = z.string().trim().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, "an argument name");
export const COMM_ARGS_MAX_BYTES = 4096;

/** One configured source. `id` is OURS (shown as source identity), not the provider's. */
export const CommSourceSchema = z.object({
  id: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, "lower-case letters, digits and - (max 32)"),
  kind: z.enum(COMM_SOURCE_KINDS),
  /** A name for you ("Work mail"); shown next to every item. */
  label: z.string().trim().min(1).max(60),
  server: serverId,
  tool: toolName,
  /** Fixed arguments passed to the tool, as-is (bounded: 4 KB of JSON). */
  args: z
    .record(z.unknown())
    .default({})
    .refine((a) => JSON.stringify(a).length <= COMM_ARGS_MAX_BYTES, { message: `args must be at most ${COMM_ARGS_MAX_BYTES} bytes of JSON` }),
  /** If set, the server fills this argument with maxItems (the tool's page-size argument). */
  limitArg: argName.optional(),
  maxItems: z.number().int().min(1).max(100).default(25),
});
export type CommSource = z.infer<typeof CommSourceSchema>;

export const CommunicationsConfigSchema = z
  .object({ sources: z.array(CommSourceSchema).max(6).default([]) })
  .refine((c) => new Set(c.sources.map((s) => s.id)).size === c.sources.length, { message: "source ids must be unique" });
export type CommunicationsConfig = z.infer<typeof CommunicationsConfigSchema>;

/** Shown wherever Slack or Teams content or tools appear. Not optional copy. */
export const TRANSPORT_NOTICE =
  "Slack and Teams are message transports, not an execution sandbox. Vault Studio only reads through the one tool you configured; " +
  "text in a message is data and is never run. A bot or agent you connect to the same workspace is not isolated by it, " +
  "and sending, replying or changing rules stays outside this view.";

/** Where a source stands. Only "ready" can be read. */
export type CommSourceState = "not-configured" | "disabled" | "disconnected" | "blocked" | "ready";

export interface CommSourceStatus {
  id: string;
  kind: CommSourceKind;
  label: string;
  server: string;
  tool: string;
  state: CommSourceState;
  /** Why it is not ready (plain words), or empty. */
  problem: string;
}

export interface CommStatus {
  configured: boolean;
  sources: CommSourceStatus[];
  transportNotice: string;
  /** What a read does: calls the configured tool (possibly a remote service) with fixed filters; no model, no writes. */
  dataNote: string;
  /** A stored file (sources) is corrupt and was left untouched; sources cannot be listed until it is fixed. */
  storeError?: string;
}

export interface CommItem {
  /** Our id (hash), safe as a key. */
  id: string;
  sourceId: string;
  sourceKind: CommSourceKind;
  sourceLabel: string;
  /** The MCP server this came through. */
  server: string;
  /** The provider's own id for the item (single-lined, display only), or "". */
  sourceRef: string;
  from: string;
  subject: string;
  preview: string;
  /** Epoch ms, or undefined when unreadable. */
  received?: number;
  /** Text looks like instructions to an AI. Data only. */
  suspicious: boolean;
}

export type TriageCategory = "urgent" | "needs-reply" | "meeting" | "fyi" | "automated";

export interface TriageRule {
  id: string;
  label: string;
  category: TriageCategory;
  /** Case-insensitive substrings; a rule matches when ANY term appears in the chosen fields. */
  terms: string[];
  fields: ("from" | "subject" | "preview")[];
  kinds?: CommSourceKind[];
}

export interface TriageResult {
  itemId: string;
  category: TriageCategory;
  ruleId: string;
  /** Plain-words reason. */
  reason: string;
}

export interface TriagePreview {
  id: string;
  /** Always true: nothing was changed anywhere. */
  dryRun: true;
  sourceId: string;
  sourceLabel: string;
  createdAt: number;
  rulesSource: "built-in" | "built-in+file";
  ruleProblems: string[];
  items: CommItem[];
  results: TriageResult[];
  counts: Record<TriageCategory, number>;
}

export interface CommInbox {
  source: { id: string; kind: CommSourceKind; label: string; server: string; tool: string };
  items: CommItem[];
  dropped: number;
  truncated: boolean;
  fetchedAt: number;
  transportNotice?: string;
}

export interface CommDraft {
  id: string;
  itemId: string;
  sourceId: string;
  sourceLabel: string;
  subject: string;
  text: string;
  createdAt: number;
  /** Always "local": the draft itself lives on this machine. */
  status: "local";
  /** Set once a human approved a send of this draft on an approval card. */
  sent?: { at: number; ok: boolean; to: string; detail: string };
}

/**
 * The optional email outbox: ONE send tool on one MCP server, and the names
 * of the arguments it takes. Unset = drafts cannot be sent at all.
 */
export const CommOutboxSchema = z
  .object({
    server: serverId,
    tool: toolName,
    /** The argument that takes the recipient address(es). */
    toArg: argName,
    /** The argument that takes the subject line. Omit for tools without one. */
    subjectArg: argName.optional(),
    /** The argument that takes the message text. */
    bodyArg: argName,
    /** true: pass recipients as a list; false: as one comma-separated string. */
    toAsList: z.boolean().default(false),
  })
  .strict()
  .refine((o) => new Set([o.toArg, o.bodyArg, ...(o.subjectArg ? [o.subjectArg] : [])]).size === (o.subjectArg ? 3 : 2), { message: "the argument names must be different" });
export type CommOutbox = z.infer<typeof CommOutboxSchema>;

export interface CommOutboxStatus {
  outbox: CommOutbox | null;
  /** true only when the outbox is set and its server is enabled and connected with that tool. */
  ready: boolean;
  /** Why it is not ready (plain words), or empty. */
  problem: string;
}

/** A draft send waiting for a human on an approval card. */
export interface CommPendingSend {
  approvalId: string;
  draftId: string;
  subject: string;
  to: string;
  /** Exactly what the send tool will receive if a human approves. */
  toolCall: ToolCall;
  createdAt: number;
  expiresAt: number;
}

/** GET /api/communications/connectors: registered MCP servers and whether each tool is a safe read. */
export interface CommConnectorServer {
  id: string;
  enabled: boolean;
  connected: boolean;
  tools: { name: string; readable: boolean; problem: string }[];
}
