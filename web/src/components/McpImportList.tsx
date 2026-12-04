/**
 * web/src/components/McpImportList.tsx — wave 9: the plain-language pieces of
 * Settings > MCP, kept free of the API client so they render in a node
 * vitest (react-dom/server): how-it-connects labels, the one state word a
 * server row shows, and the import checklist (Kiro / Claude Code; it renders
 * the candidates of POST /api/mcp/import's dry run).
 */
import { useId } from "react";
import type { McpImportCandidate, McpServerPublic, McpTestResult } from "../../../shared/types";
import { describeMcpServer } from "../../../shared/mcp-known";

/** Plain words for how a server connects. */
export function transportLabel(t: "stdio" | "http" | "sse"): string {
  return t === "stdio" ? "Runs a program on this machine" : t === "http" ? "Web address" : "Web address (older SSE kind)";
}

export type StateTone = "ok" | "warn" | "bad" | "dim";

/**
 * The ONE state a server row shows: "Needs a value: KEY" / "Test failed:
 * reason" / "Off" / "Working" / "On" (switched on, not connected yet). A
 * failed connect while switched on reads as a failed test too.
 */
export function serverStateWord(s: McpServerPublic, test?: McpTestResult): { text: string; tone: StateTone } {
  if (s.missing.length > 0) return { text: `Needs a value: ${s.missing.join(", ")}`, tone: "warn" };
  // A live connection outranks an older failed test on the same row.
  if (s.enabled && s.status.connected) return { text: "Working", tone: "ok" };
  if (test && !test.ok) return { text: `Test failed: ${test.error ?? "unknown error"}`, tone: "bad" };
  if (!s.enabled) return { text: "Off", tone: "dim" };
  if (s.status.error) return { text: `Test failed: ${s.status.error}`, tone: "bad" };
  return { text: "On", tone: "dim" };
}

/** Theme colour per tone (undefined = the chip's own colour). */
export const toneColor: Record<StateTone, string | undefined> = { ok: "var(--ok)", warn: "var(--warn)", bad: "var(--danger)", dim: undefined };

/** "used by 3 agents · in your Kiro settings". */
export function usedByText(c: Pick<McpImportCandidate, "referencedBy" | "inSettings">): string {
  const parts: string[] = [];
  if (c.referencedBy > 0) parts.push(`used by ${c.referencedBy} agent${c.referencedBy === 1 ? "" : "s"}`);
  if (c.inSettings) parts.push("in your Kiro settings");
  return parts.join(" · ") || "not used by any agent";
}

/** Whether a candidate can be ticked (not added yet, nothing stops it). */
export const canImport = (c: McpImportCandidate): boolean => !c.alreadyAdded && !c.error;

/** Wave 9b: a plugin-supplied description wins; otherwise the built-in list. */
export function describeCandidate(c: { name: string; description?: string }): string {
  return c.description ?? describeMcpServer(c.name);
}

/** Candidates whose name or description contains `filter` (case-insensitive). */
export function filterCandidates(servers: readonly McpImportCandidate[], filter: string): McpImportCandidate[] {
  const q = filter.trim().toLowerCase();
  if (!q) return [...servers];
  return servers.filter((c) => c.name.toLowerCase().includes(q) || describeCandidate(c).toLowerCase().includes(q));
}

const dim = { color: "var(--text-dim)", fontSize: 12 } as const;

/**
 * The checklist of servers found in a Kiro / Claude Code config: name, plain
 * description, "used by N agents" (Kiro only), an "Already added" badge, the
 * value names that go to the secrets store, notes, and why a server cannot
 * be imported. Ticking is the caller's state; the key is the candidate name.
 */
export function ImportList({
  servers,
  selected,
  onToggle,
  showUsage = true,
}: {
  servers: readonly McpImportCandidate[];
  selected: ReadonlySet<string>;
  onToggle: (name: string, checked: boolean) => void;
  /** Kiro agent usage is meaningless for Claude Code, so its list hides the chip. */
  showUsage?: boolean;
}) {
  const base = useId();
  return (
    <ul data-testid="mcp-import-list" aria-label="MCP servers found in Kiro" style={{ listStyle: "none", margin: 0, padding: 0, maxHeight: 420, overflowY: "auto" }}>
      {servers.map((c, i) => {
        const ok = canImport(c);
        const inputId = `${base}-${i}`;
        const needs = [...c.envKeys, ...c.headerKeys];
        return (
          <li key={c.name} data-testid={`mcp-import-item-${c.name}`} style={{ padding: "6px 0", borderBottom: "1px solid var(--border)", opacity: ok ? 1 : 0.7 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <input
                id={inputId}
                type="checkbox"
                data-testid={`mcp-import-check-${c.name}`}
                checked={ok && selected.has(c.name)}
                disabled={!ok}
                onChange={(e) => onToggle(c.name, e.target.checked)}
              />
              <label htmlFor={inputId} style={{ fontWeight: 600 }}>{c.name}</label>
              {c.alreadyAdded && <span className="vs-chip" data-testid={`mcp-import-added-${c.name}`}>Already added</span>}
              {showUsage && <span className="vs-chip" data-testid={`mcp-import-used-${c.name}`}>{usedByText(c)}</span>}
              {c.disabledInSource && <span className="vs-chip">off where it came from</span>}
            </div>
            <div style={{ fontSize: 13, marginLeft: 24 }} data-testid={`mcp-import-desc-${c.name}`}>{describeCandidate(c)}</div>
            {needs.length > 0 && ok && (
              <div style={{ ...dim, marginLeft: 24 }}>Its values are copied into this machine&apos;s secrets store: {needs.join(", ")}</div>
            )}
            {c.warnings.map((w) => (
              <div key={w} style={{ ...dim, marginLeft: 24 }}>Note: {w}</div>
            ))}
            {c.error && (
              <div style={{ ...dim, color: "var(--danger)", marginLeft: 24 }} data-testid={`mcp-import-problem-${c.name}`}>Cannot add: {c.error}</div>
            )}
            <details style={{ ...dim, marginLeft: 24 }}>
              <summary>Details</summary>
              <div>How it connects: {transportLabel(c.transport)}</div>
              <div className="mono" style={{ wordBreak: "break-all" }}>{c.transport === "stdio" ? [c.command, ...c.args].join(" ") : c.url}</div>
              <div>From: <span className="mono">{c.from}</span></div>
              {c.id !== c.name && <div>Vault Studio id: <span className="mono">{c.id || "(none)"}</span></div>}
              {c.variants > 1 && <div>Set up {c.variants} different ways in Kiro; this is {c.inSettings ? "the one in your Kiro settings" : "the one most agents use"}.</div>}
            </details>
          </li>
        );
      })}
    </ul>
  );
}
