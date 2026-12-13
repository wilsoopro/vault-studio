/**
 * web/src/components/McpConnect.tsx — the "Connect an app" pieces of
 * Settings > MCP, kept free of the API client so they render in a node vitest
 * (react-dom/server): the six app cards and which preset each one uses, the
 * one help line a card shows, the search over the preset list, the one fix a
 * failed Connect suggests, the card itself, and the one-line import result
 * ("Found N tools already set up in ...").
 */
import type { ReactNode } from "react";
import type { McpImportSource, McpPreset, McpServerPublic } from "../../../shared/types";
import { programOf } from "../../../shared/mcp-known";

const dim = { color: "var(--text-dim)", fontSize: 13 } as const;
const bad = { color: "var(--danger)", fontSize: 13 } as const;
const okColor = "var(--ok, #3fb950)";

/* --------------------------------- the apps -------------------------------- */

/** One "Connect an app" card. No `presetId` = not offered yet ("Coming soon"). */
export interface ConnectApp {
  id: string;
  name: string;
  /** The one help line (12 words at most). */
  help: string;
  /** The preset Connect creates the server from. */
  presetId?: string;
  /** Other presets whose server also counts as this app being connected. */
  also?: readonly string[];
  /** One extra line shown under Details. */
  detail?: string;
}

const GOOGLE_DETAIL = "Gmail, Calendar and Google Drive share one Google sign-in. It starts read-only.";

/**
 * The six cards. Gmail, Google Drive and Calendar all use the one "google"
 * preset (read-only by default): its notes say two Google servers share one
 * sign-in and their permissions can clash, so the cards share one server
 * rather than starting one each. There is no vetted browser preset in the
 * repo, so Browser is shown as "Coming soon".
 */
export const CONNECT_APPS: readonly ConnectApp[] = [
  { id: "gmail", name: "Gmail", help: "Search and read your mail. Starts read-only.", presetId: "google", detail: GOOGLE_DETAIL },
  { id: "google-drive", name: "Google Drive", help: "Search and read your Drive files. Starts read-only.", presetId: "google", also: ["google-workspace"], detail: GOOGLE_DETAIL },
  { id: "calendar", name: "Calendar", help: "See your Google Calendar events. Starts read-only.", presetId: "google", detail: GOOGLE_DETAIL },
  { id: "outlook", name: "Outlook", help: "Read your Outlook mail and calendar. Read-only.", presetId: "ms365-outlook", also: ["ms365-outlook-full"] },
  { id: "slack", name: "Slack", help: "Read channels and threads in your Slack workspace.", presetId: "slack" },
  { id: "browser", name: "Browser", help: "Open pages, click and type in a web browser." },
];

/** Short help lines for the built-in presets (their full description sits under Details). */
const PRESET_HELP: Readonly<Record<string, string>> = {
  "ms365-outlook": "Read your Outlook mail and calendar. Read-only.",
  "ms365-outlook-full": "Read, send and file Outlook mail; change calendar events.",
  "google-workspace": "Search and read Drive files, Docs and Sheets. Read-only.",
  google: "Read Gmail, Calendar and Drive with one sign-in. Starts read-only.",
  "aws-account": "Run AWS commands on your account. Read-only by default.",
  github: "Your repositories, issues and pull requests on GitHub.",
  slack: "Read channels and threads in your Slack workspace.",
};

export const HELP_MAX_WORDS = 12;

/** The first sentence of `text`, cut to 12 words. */
export function helpLine(text: string): string {
  const first = (text.trim().split(/(?<=[.!?])\s/)[0] ?? "").trim();
  if (!first) return "No description yet.";
  const words = first.split(/\s+/);
  return words.length <= HELP_MAX_WORDS ? first : `${words.slice(0, HELP_MAX_WORDS).join(" ")}…`;
}

/** The one help line of a preset: the built-in short line, else its description cut down. */
export function presetHelp(preset: Pick<McpPreset, "id" | "description">): string {
  return PRESET_HELP[preset.id] ?? helpLine(preset.description);
}

/** Presets whose name or help text contains `query` (case-insensitive). */
export function filterPresets<T extends Pick<McpPreset, "id" | "name" | "description">>(presets: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...presets];
  return presets.filter((p) => [p.name, presetHelp(p), p.description].some((t) => t.toLowerCase().includes(q)));
}

/* ------------------------------- card state -------------------------------- */

/**
 * What a preset's Connect is doing right now. The page keeps ONE of these per
 * preset id, so cards that share a preset (Gmail, Google Drive and Calendar)
 * cannot run two Connects at once. `card` is the card that asked: its form
 * and its failure show on that card only; "testing" shows on all of them.
 */
export type CardOp = { kind: "form"; card?: string } | { kind: "testing" } | { kind: "failed"; error: string; card?: string };
export type CardState = { kind: "idle" } | { kind: "soon" } | { kind: "connected" } | { kind: "already" } | CardOp;

/**
 * A card's state: a running Connect (or its failure) first, then the server
 * itself. Switched on with no connection error counts as connected; switched
 * off (even if added) offers Connect again. `lookalike`: no server was made
 * from this card's preset, but one that launches the same program exists
 * (an import, or one added by hand). The card then only points to "Your
 * apps": it never connects, tests or writes a key into a server whose launch
 * line is not the preset's own.
 */
export function cardState(
  server: McpServerPublic | undefined,
  op: CardOp | undefined,
  offered = true,
  ctx: { card?: string; lookalike?: boolean } = {},
): CardState {
  if (!offered) return { kind: "soon" };
  if (!server && ctx.lookalike) return { kind: "already" };
  if (op && (op.kind === "testing" || op.card === undefined || op.card === ctx.card)) return op;
  if (!server?.enabled) return { kind: "idle" };
  return server.status.error && !server.status.connected ? { kind: "failed", error: server.status.error } : { kind: "connected" };
}

/** The first line of an error, kept short enough for one red line. */
export function shortError(error: string): string {
  const line = (error.split("\n")[0] ?? "").trim();
  return line.length > 160 ? `${line.slice(0, 157)}…` : line || "the test did not pass";
}

const INSTALL_NAME: Readonly<Record<string, string>> = { uvx: "uv", npx: "Node.js" };

/** The ONE fix a failed Connect suggests, picked from the error text. */
export function connectFix(preset: Pick<McpPreset, "transport" | "command" | "setupNote">, error: string): string {
  const again = "then press Connect again.";
  if (/\bfill in\b/i.test(error)) return `Type the missing value, ${again}`;
  if (preset.transport === "stdio" && /ENOENT|not found|not recognized|not installed/i.test(error)) {
    const program = programOf(preset.command) ?? preset.command ?? "the program";
    return `Install ${INSTALL_NAME[program] ?? program}, ${again}`;
  }
  if (/\b(401|403)\b|unauthori[sz]ed|forbidden|invalid.{0,12}(token|key)/i.test(error)) return "Under Your apps, open Details, press Edit this app, retype the key.";
  if (/timed out|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|network/i.test(error)) return `Check your internet connection, ${again}`;
  if (preset.setupNote) return `Open Details and do the one-time sign-in, ${again}`;
  return `Open Details to check the setup, ${again}`;
}

/* ------------------------------ the import line ---------------------------- */

export const SOURCE_LABEL: Record<McpImportSource, string> = { kiro: "Kiro", claude: "Claude Code" };

/**
 * What the scan on open found in one tool: `fresh` can still be added, `total`
 * includes ones already added. A tool id found in two tools is counted once,
 * for the first tool that has it, so "Found N" is what Yes can add.
 */
export interface ImportFound {
  source: McpImportSource;
  fresh: number;
  total: number;
}

/** The line after Yes: how many were added, and what stopped the rest when a tool's import failed. */
export function importDoneText(added: number, failure?: string): string {
  const base = added > 0 ? `Added ${added}, switched off. Switch on the ones you want below.` : "Nothing was added.";
  return failure ? `${base} Could not add the rest: ${shortError(failure)}. Press Look again.` : base;
}
export type ImportScan = { kind: "loading" } | { kind: "error"; message: string } | { kind: "done"; found: readonly ImportFound[] };

const joinNames = (names: string[]): string => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
const apps = (n: number): string => `${n} app${n === 1 ? "" : "s"}`;

/** The one line the scan shows. It always says something: loading, found N, none, or why it failed. */
export function importLineText(scan: ImportScan): string {
  if (scan.kind === "loading") return "Looking for apps you already set up…";
  if (scan.kind === "error") return `Could not look for your apps: ${scan.message}`;
  const fresh = scan.found.filter((f) => f.fresh > 0);
  const n = fresh.reduce((sum, f) => sum + f.fresh, 0);
  if (n > 0) return `Found ${apps(n)} already set up in ${joinNames(fresh.map((f) => SOURCE_LABEL[f.source]))}. Add ${n === 1 ? "it" : "them"} here?`;
  const added = scan.found.reduce((sum, f) => sum + f.total, 0);
  return added > 0 ? `No new apps found. ${apps(added)} already added.` : "No apps found in Kiro or Claude Code.";
}

/**
 * "Found 6 apps already set up in Claude Code. Add them here?" with "Add all
 * of them" (switched off) and "Choose which" (open the checklist). With nothing
 * new it says so and offers Look again; it is never blank.
 */
export function ImportLineView({
  scan,
  busy = false,
  done,
  onYes,
  onPick,
  onRescan,
}: {
  scan: ImportScan;
  busy?: boolean;
  /** What the last Yes did ("Added 6, switched off ..."). */
  done?: string;
  onYes?: () => void;
  onPick?: () => void;
  onRescan?: () => void;
}) {
  const hasNew = scan.kind === "done" && scan.found.some((f) => f.fresh > 0);
  const hasAny = scan.kind === "done" && scan.found.some((f) => f.total > 0);
  return (
    <div data-testid="mcp-import-line" data-state={scan.kind === "done" ? (hasNew ? "found" : "none") : scan.kind} style={{ marginBottom: 10 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 14 }}>
        <span role={scan.kind === "error" ? "alert" : "status"} aria-busy={scan.kind === "loading"} data-testid="mcp-import-line-text" style={scan.kind === "error" ? bad : undefined}>
          {importLineText(scan)}
        </span>
        {hasNew && (
          <button type="button" className="vs-btn" data-testid="mcp-import-yes" disabled={busy} onClick={onYes}>{busy ? "Adding…" : "Add all of them"}</button>
        )}
        {hasAny && (
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="mcp-import-open" disabled={busy} onClick={onPick}>Choose which</button>
        )}
        {scan.kind !== "loading" && !hasNew && (
          <button type="button" data-testid="mcp-import-rescan" onClick={onRescan} style={{ background: "none", border: 0, padding: 0, color: "var(--accent)", cursor: "pointer", textDecoration: "underline", font: "inherit" }}>
            Look again
          </button>
        )}
      </div>
      {done && <div role="status" data-testid="mcp-import-line-done" style={dim}>{done}</div>}
    </div>
  );
}

/* ---------------------------------- the card ------------------------------- */

/**
 * One app: its name, one help line and one Connect button. A green tick when
 * the test passed and it is switched on; one red line plus one fix when the
 * test failed (the server stays switched off). Everything else sits under
 * the Details fold.
 */
export function AppCardView({
  testId,
  name,
  help,
  state,
  fix,
  onConnect,
  form,
  details,
}: {
  testId: string;
  name: string;
  help: string;
  state: CardState;
  /** The one fix shown under a failure. */
  fix?: string;
  onConnect?: () => void;
  /** The sign-in / key form, shown while state is "form". */
  form?: ReactNode;
  details?: ReactNode;
}) {
  return (
    <li className="vs-card" data-testid={testId} data-state={state.kind} style={{ padding: 10, marginBottom: 8 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 180px", minWidth: 0 }}>
          <strong>{name}</strong>
          <div style={dim}>{help}</div>
        </div>
        {state.kind === "connected" && (
          <span role="status" data-testid={`${testId}-ok`} style={{ color: okColor, fontSize: 13 }}>✓ Connected</span>
        )}
        {/* A server that only launches the same program: point to it, offer no Connect. */}
        {state.kind === "already" && <span role="status" data-testid={`${testId}-already`} style={dim}>Already added, see Your apps</span>}
        {state.kind === "soon" && <button type="button" className="vs-btn-ghost vs-btn" data-testid={`${testId}-connect`} disabled>Coming soon</button>}
        {state.kind === "testing" && <button type="button" className="vs-btn" data-testid={`${testId}-connect`} disabled aria-busy="true">Connecting…</button>}
        {(state.kind === "idle" || state.kind === "failed") && (
          <button type="button" className="vs-btn" data-testid={`${testId}-connect`} aria-label={`Connect ${name}`} onClick={onConnect}>Connect</button>
        )}
      </div>
      {state.kind === "failed" && (
        <>
          <div role="alert" data-testid={`${testId}-error`} style={{ ...bad, marginTop: 6, overflowWrap: "anywhere" }}>Could not connect: {shortError(state.error)}</div>
          {fix && <div data-testid={`${testId}-fix`} style={dim}>{fix}</div>}
        </>
      )}
      {state.kind === "form" && form}
      {details && (
        <details data-testid={`${testId}-details`} style={{ ...dim, marginTop: 6 }}>
          <summary>Details</summary>
          {details}
        </details>
      )}
    </li>
  );
}
