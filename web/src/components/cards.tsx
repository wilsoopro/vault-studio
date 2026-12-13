/**
 * web/src/components/cards.tsx — the transcript's building blocks: markdown,
 * collapsible tool-call cards, unified-diff cards, the inline approval card,
 * clickable [OPTIONS: a | b] chips, and the per-turn token/cost badge.
 * Fix3: the shell isolation help line (ShellIsolationNote) Settings shows.
 */
import { memo, useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import type { ToolItem } from "../store";
import { renderMarkdown, highlightCodeBlocks, markdownBlocks } from "../lib/markdown";
import type { ThemeId } from "../lib/theme";
import { copyText } from "../lib/clipboard";
import { SHELL_UNCONFINED_NOTE } from "@shared/types";
import { SAFETY_WORDS, TIMED_MODE_SHORT } from "../lib/approval-modes";

/**
 * ui-themes: the code-block Copy button lives inside the markdown HTML string,
 * so it is handled by delegation here. The label (and accessible name) flips
 * to "Copied" / "Copy failed" briefly, then back.
 */
async function onCodeCopyClick(e: React.MouseEvent<HTMLDivElement>): Promise<void> {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".vs-code-copy");
  if (!btn) return;
  const code = btn.closest(".vs-code")?.querySelector("pre")?.textContent ?? "";
  const show = (label: string, aria: string) => {
    btn.textContent = label;
    btn.setAttribute("aria-label", aria);
  };
  // copyText falls back to execCommand("copy") on insecure (plain-HTTP)
  // origins, where navigator.clipboard does not exist.
  if (await copyText(code)) show("Copied", "Copied: copy code");
  else show("Copy failed", "Copy failed: copy code");
  window.setTimeout(() => show("Copy", "Copy code"), 1500);
}

/**
 * One top-level markdown block (lib/markdown.ts markdownBlocks), rendered and
 * highlighted only when its own text changes. `live`: the growing last block
 * of a reply still streaming; its code fence may be unclosed, so it is
 * highlighted once it is complete.
 */
const MarkdownBlock = memo(function MarkdownBlock({ text, theme, live }: { text: string; theme: ThemeId; live: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // ui-themes: keep the SAME { __html } object across re-renders. React 19
  // re-assigns innerHTML whenever that prop object changes identity, so an
  // inline literal wiped shiki's highlighting (and any "Copied" label, and
  // the button under the pointer mid-click) on every unrelated re-render,
  // e.g. the pane's mousedown-to-activate.
  const html = useMemo(() => ({ __html: renderMarkdown(text) }), [text]);
  useEffect(() => {
    if (!live && ref.current) void highlightCodeBlocks(ref.current, theme);
  }, [text, theme, live]);
  return <div ref={ref} className="vs-md-block" dangerouslySetInnerHTML={html} />;
});

/**
 * Render untrusted model markdown safely, then highlight code blocks.
 *
 * Chat window UX: rendered block by block, so a streamed chunk re-renders
 * only the block it grew (each finished block keeps its DOM, its code
 * highlighting and any text selection in it). Pass `streaming` while the
 * text is still arriving.
 */
export function Markdown({ text, theme, streaming = false }: { text: string; theme: ThemeId; streaming?: boolean }) {
  const blocks = useMemo(() => markdownBlocks(text), [text]);
  // key={theme}: an unchanged html object is never re-applied, so blocks
  // shiki already coloured would keep the OLD theme. Remounting on a theme
  // change re-renders the plain HTML for re-highlighting.
  return (
    <div key={theme} className="vs-markdown" onClick={(e) => void onCodeCopyClick(e)}>
      {blocks.map((block, i) => (
        <MarkdownBlock key={i} text={block} theme={theme} live={streaming && i === blocks.length - 1} />
      ))}
    </div>
  );
}

const OPTIONS_RE = /\[OPTIONS:\s*([^\]]+)\]/g;

/** Extract `[OPTIONS: a | b]` choices from assistant text. */
export function parseOptions(text: string): string[] {
  const out: string[] = [];
  let m: RegExpExecArray | null;
  OPTIONS_RE.lastIndex = 0;
  while ((m = OPTIONS_RE.exec(text))) {
    for (const part of m[1]!.split("|")) {
      const t = part.trim();
      if (t) out.push(t);
    }
  }
  return out;
}

export function OptionsChips({ options, onPick }: { options: string[]; onPick: (choice: string) => void }) {
  if (options.length === 0) return null;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }} data-testid="options-chips">
      {options.map((o, i) => (
        <button key={i} type="button" className="vs-chip vs-chip-action" onClick={() => onPick(o)}>
          {o}
        </button>
      ))}
    </div>
  );
}

function argsPreview(args: Record<string, unknown>): string {
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return String(args);
  }
}

/**
 * Fix3 (review W2 NEW 1): the approval-mode help line about the shell tool's
 * isolation on this host (Settings). `mode` is GET /api/builds/sandbox's
 * (undefined while it loads: nothing is shown yet).
 */
export function ShellIsolationNote({ mode, approval }: { mode: "bwrap" | "none" | undefined; approval?: string }) {
  if (mode === undefined) return null;
  // Not boxed in is normal on Windows, so it reads grey. It turns red only
  // at the two loosest approval modes (see shellNoteIsUrgent).
  const risky = mode === "none" && shellNoteIsUrgent(approval);
  return (
    <div role="note" data-testid="shell-isolation-note" data-tone={risky ? "danger" : "neutral"} style={{ marginTop: 4, fontSize: 12, color: risky ? "var(--danger)" : "var(--text-dim)" }}>
      {mode === "none" ? SHELL_NOT_BOXED_LINE : "Commands are boxed in."}
      {/* The technical detail (bwrap, unconfined) stays inside this fold. */}
      <details data-testid="shell-isolation-more" style={{ marginTop: 2, color: "var(--text-dim)" }}>
        <summary className="vs-link" style={{ cursor: "pointer", width: "fit-content" }}>Learn more</summary>
        <p style={{ margin: "4px 0 0" }}>
          {mode === "none"
            ? `Shell isolation: bwrap missing, so commands run unconfined. ${SHELL_UNCONFINED_NOTE} ${SHELL_ASK_LINE}`
            : "Shell isolation: bwrap. A shell command runs read-only outside your roots, with the credential folders and the data home hidden and its own process view; the network stays on."}
          {" "}More in docs/SECURITY.md.
        </p>
      </details>
    </div>
  );
}

/** The plain line shown when shell commands have no OS sandbox on this computer. */
export const SHELL_NOT_BOXED_LINE = "Commands are not boxed in. On Windows this is normal. Keep Ask before changes on.";

/**
 * Which levels ask before a shell command (server/approval/engine.ts): only
 * the timed mode runs it unasked; "trust" asks, until the shell is approved
 * for the chat.
 */
export const SHELL_ASK_LINE = `In ${TIMED_MODE_SHORT} a command runs without asking. In ${SAFETY_WORDS.trust.label}, Studio asks first. After Approve for this chat, later commands in that chat run without asking.`;

/**
 * The approval modes in which the not-boxed-in note turns red.
 * Red at "trust" is an owner ruling: one "Approve for this chat" there lets later commands run unasked.
 */
export function shellNoteIsUrgent(approval: string | undefined): boolean {
  return approval === "trust" || approval === "yolo";
}

export function ToolCallCard({ tool }: { tool: ToolItem }) {
  const blocked = Boolean(tool.result && tool.isError && /blocked:/i.test(tool.result));
  // ui-themes: a status word drives the card's left-rule colour via
  // data-status (styles.css .vs-tool[data-status]); the status chip spells it
  // out so the state never relies on colour alone.
  const status = blocked ? "blocked" : tool.isError ? "error" : tool.result !== undefined ? "done" : tool.approvalPending ? "waiting" : "running";
  return (
    <details className="vs-card vs-tool" data-status={status} data-testid="tool-card" open>
      <summary className="vs-tool-head">
        <span className="vs-tool-icon" aria-hidden="true">⚙</span>
        <span className="vs-tool-kind">Tool</span>
        <span className="mono vs-tool-name">{tool.name}</span>
        {tool.decision?.auto && (
          <span className="vs-chip" title={tool.decision.reason}>
            auto: {tool.decision.decision}
          </span>
        )}
        {blocked && (
          <span className="vs-chip vs-chip-danger" data-testid="tool-blocked">
            blocked
          </span>
        )}
        {tool.isError && !blocked && <span className="vs-chip vs-chip-danger">error</span>}
        {!tool.isError && <span className="vs-chip vs-tool-status">{status}</span>}
        {tool.unconfined && (
          <span className="vs-chip vs-chip-warn" data-testid="tool-unconfined" title={SHELL_UNCONFINED_NOTE}>
            unconfined
          </span>
        )}
      </summary>
      <div className="vs-tool-body">
        <div className="vs-tool-label">args</div>
        <pre className="mono vs-tool-pre">{argsPreview(tool.args)}</pre>
        {tool.result !== undefined && (
          <>
            <div className="vs-tool-label">result</div>
            <pre className={clsx("mono", "vs-tool-pre", tool.isError && "vs-tool-pre-error")} data-testid="tool-result">
              {tool.result}
            </pre>
          </>
        )}
      </div>
    </details>
  );
}

export function DiffCard({ path, unified }: { path: string; unified: string }) {
  return (
    <div className="vs-card" style={{ padding: "8px 12px", margin: "6px 0" }} data-testid="diff-card">
      <div className="mono" style={{ color: "var(--text-dim)", fontSize: 12, marginBottom: 4 }}>diff · {path}</div>
      <div className="vs-diff">
        {unified.split("\n").map((line, i) => {
          const cls = line.startsWith("+") && !line.startsWith("+++") ? "add" : line.startsWith("-") && !line.startsWith("---") ? "del" : line.startsWith("@@") || line.startsWith("+++") || line.startsWith("---") ? "meta" : "";
          return (
            <div key={i} className={cls}>
              {line || "\u00a0"}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ApprovalCard({
  tool,
  onDecision,
}: {
  tool: ToolItem;
  onDecision: (decision: "approve" | "approve-session" | "deny", editedArgs?: Record<string, unknown>) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [argsText, setArgsText] = useState(() => argsPreview(tool.args));
  const [argErr, setArgErr] = useState<string | undefined>();

  function approveEdited() {
    try {
      const parsed = JSON.parse(argsText) as Record<string, unknown>;
      onDecision("approve", parsed);
    } catch (e) {
      setArgErr((e as Error).message);
    }
  }

  return (
    <div className="vs-card vs-approval" data-testid="approval-card" role="group" aria-label={`Approve tool ${tool.name}`}>
      <div className="vs-approval-head">
        <span className="vs-approval-badge">Approval needed</span>
        <span>
          Approve <span className="mono" style={{ color: "var(--text)" }}>{tool.name}</span>?
        </span>
      </div>
      {editing ? (
        <div style={{ marginBottom: 8 }}>
          <label htmlFor={`args-${tool.id}`} style={{ fontSize: 12, color: "var(--text-dim)" }}>Edit args (JSON)</label>
          <textarea id={`args-${tool.id}`} className="vs-textarea mono" rows={5} value={argsText} onChange={(e) => setArgsText(e.target.value)} />
          {argErr && <div style={{ color: "var(--danger)", fontSize: 12 }}>{argErr}</div>}
        </div>
      ) : (
        <pre className="mono vs-tool-pre" style={{ margin: "0 0 8px" }}>{argsPreview(tool.args)}</pre>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {editing ? (
          <button type="button" className="vs-btn" data-testid="approve-edited" onClick={approveEdited}>Approve edited</button>
        ) : (
          <button type="button" className="vs-btn" data-testid="approve" onClick={() => onDecision("approve")}>Approve</button>
        )}
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="approve-session" onClick={() => onDecision("approve-session")}>Approve for this chat</button>
        <button type="button" className="vs-btn-danger vs-btn" data-testid="deny" onClick={() => onDecision("deny")}>Deny</button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="edit-args" onClick={() => setEditing((v) => !v)}>{editing ? "Cancel edit" : "Edit args"}</button>
      </div>
    </div>
  );
}

/**
 * Item 3: the "lessons applied" chip. Shown on an assistant reply when learned
 * lessons were re-injected into the prompt that produced it. Id/count only (no
 * lesson text crosses the wire); the ids are persisted on the turn, so the chip
 * survives a session reload. The ids are listed on hover for provenance.
 */
export function LessonsAppliedChip({ ids }: { ids?: string[] }) {
  if (!ids || ids.length === 0) return null;
  return (
    <span
      className="vs-chip"
      data-testid="lessons-chip"
      title={`Lessons applied: ${ids.join(", ")}`}
      style={{ color: "var(--accent)", marginTop: 4, display: "inline-block" }}
    >
      ⚡ {ids.length} {ids.length === 1 ? "lesson" : "lessons"} applied
    </span>
  );
}

export function TokenCostBadge({ usage }: { usage?: { in: number; out: number; costUsd?: number } }) {
  if (!usage) return null;
  return (
    <span className="vs-chip" data-testid="token-badge" title="tokens this turn">
      ↑{usage.in} ↓{usage.out}
      {usage.costUsd !== undefined ? ` · $${usage.costUsd.toFixed(4)}` : ""}
    </span>
  );
}
