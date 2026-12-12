/**
 * web/src/components/DeckPanel.tsx — the Command Deck gaps for one chat pane
 * (wave 4, #7): the files this session's tools wrote (artifacts), its runs
 * from the ledger, and "Save to vault" (markdown export into vault.root).
 *
 * Opened from the pane header. An artifact opens read-only in the panel
 * (the server only serves paths this session's ledger recorded, inside the
 * workspace roots). Export never replaces an existing note without the user
 * choosing "Replace it".
 */
import { useCallback, useEffect, useState } from "react";
import type { RunRecord, SessionArtifact } from "@shared/types";
import { api, ApiError } from "../api/client";
import { useStore } from "../store";
import { SETTINGS_PATHS as SP } from "@shared/settings-paths";

const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const base = (p: string) => p.split(/[\\/]/).pop() ?? p;

export function DeckPanel({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const vault = useStore((s) => s.config?.vault ?? null);
  const [artifacts, setArtifacts] = useState<SessionArtifact[]>([]);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [open, setOpen] = useState<{ path: string; content: string; truncated: boolean } | undefined>();
  const [msg, setMsg] = useState<{ ok: boolean; text: string; exists?: boolean } | undefined>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.sessionArtifacts(sessionId).then(setArtifacts).catch(() => setArtifacts([]));
    api.listRuns(sessionId).then(setRuns).catch(() => setRuns([]));
  }, [sessionId]);
  useEffect(load, [load]);

  async function view(a: SessionArtifact) {
    try {
      const f = await api.sessionArtifactFile(sessionId, a.path);
      setOpen({ path: f.path, content: f.content, truncated: f.truncated });
    } catch (e) {
      setMsg({ ok: false, text: errMessage(e) });
    }
  }

  async function exportIt(overwrite: boolean) {
    setBusy(true);
    try {
      const r = await api.exportSession(sessionId, { overwrite });
      setMsg({ ok: true, text: `Saved to the vault: ${r.file}` });
    } catch (e) {
      setMsg({ ok: false, text: errMessage(e), ...(e instanceof ApiError && e.status === 409 ? { exists: true } : {}) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="vs-deck-panel" data-testid="deck-panel" aria-label="Chat artifacts, runs and saving to your vault">
      <div className="vs-deck-head">
        <strong>Deck</strong>
        <button type="button" className="vs-btn-ghost vs-btn" onClick={load}>Refresh</button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="deck-close" aria-label="Close the deck panel" onClick={onClose}>✕</button>
      </div>

      <section aria-labelledby={`deck-export-${sessionId}`}>
        <h4 id={`deck-export-${sessionId}`}>Save to vault</h4>
        {vault ? (
          <>
            <button type="button" className="vs-btn" data-testid="deck-export" disabled={busy} onClick={() => void exportIt(false)}>Save transcript as a note</button>
            <div className="vs-cc-muted">Written as markdown under <span className="mono">Sessions/</span> in your notes vault.</div>
          </>
        ) : (
          <div className="vs-cc-muted" data-testid="deck-export-novault">Set a notes vault in {SP.notes} to save transcripts there.</div>
        )}
        {msg && (
          <div role="status" data-testid="deck-msg" className={msg.ok ? "vs-cc-result" : "vs-cc-result vs-cc-result-bad"}>
            {msg.text}
            {msg.exists && (
              <button type="button" className="vs-btn-ghost vs-btn" data-testid="deck-export-overwrite" onClick={() => void exportIt(true)}>Replace it</button>
            )}
          </div>
        )}
      </section>

      <section aria-labelledby={`deck-art-${sessionId}`}>
        <h4 id={`deck-art-${sessionId}`}>Artifacts ({artifacts.length})</h4>
        {artifacts.length === 0 ? (
          <div className="vs-cc-muted">Files this chat's tools write appear here.</div>
        ) : (
          <ul className="vs-deck-list" data-testid="deck-artifacts">
            {artifacts.map((a) => (
              <li key={a.path}>
                <button type="button" className="vs-link vs-deck-file" title={a.path} disabled={!a.exists} onClick={() => void view(a)}>
                  {base(a.path)}
                </button>
                <span className="vs-cc-muted">{a.exists ? `${a.bytes} B` : "removed"}</span>
              </li>
            ))}
          </ul>
        )}
        {open && (
          <div className="vs-deck-preview" data-testid="deck-preview">
            <div className="vs-deck-head">
              <span className="mono" title={open.path}>{base(open.path)}</span>
              <button type="button" className="vs-btn-ghost vs-btn" aria-label="Close preview" onClick={() => setOpen(undefined)}>✕</button>
            </div>
            <pre className="mono">{open.content}{open.truncated ? "\n[… only the first 1 MiB is shown]" : ""}</pre>
          </div>
        )}
      </section>

      <section aria-labelledby={`deck-runs-${sessionId}`}>
        <h4 id={`deck-runs-${sessionId}`}>Runs ({runs.length})</h4>
        <ul className="vs-deck-list" data-testid="deck-runs">
          {runs.slice(0, 20).map((r) => (
            <li key={r.id} data-testid="deck-run">
              <span className="vs-chip" data-status={r.status}>{r.status}</span>
              <span className="vs-deck-run-text" title={r.prompt}>{r.prompt}</span>
              <span className="vs-cc-muted mono">{r.provider}/{r.model}</span>
            </li>
          ))}
        </ul>
      </section>
    </aside>
  );
}
