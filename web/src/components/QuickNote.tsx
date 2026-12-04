/**
 * web/src/components/QuickNote.tsx — Home's quick capture (wave 7, #26).
 *
 * One line typed here is appended under `## Quick Capture` in today's daily
 * note (POST /api/notes/quick), stamped HH:MM in the configured timezone.
 * "Split today's note" mirrors each `##` section into its own file under
 * `<date>/` (POST /api/notes/split). The server does every check that
 * matters (realpath inside vault.root, one line, size cap, redaction); the
 * browser only refuses empty or over-long text first so the user gets the
 * reason without a round trip. Results are shown as plain text.
 */
import { useId, useState } from "react";
import type { DailySplitResult } from "@shared/types";
import { api } from "../api/client";
import { QUICK_NOTE_MAX, quickNoteProblem } from "../lib/wave7";

export function QuickNote({ date, onSaved }: { date: string; onSaved: () => void }) {
  const inputId = useId();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | undefined>();
  const [split, setSplit] = useState<DailySplitResult | undefined>();

  async function capture(): Promise<void> {
    const problem = quickNoteProblem(text);
    if (problem) {
      setMsg({ ok: false, text: problem });
      return;
    }
    setBusy(true);
    try {
      const r = await api.quickNote({ text, date });
      setText("");
      setMsg({ ok: true, text: `Added to ${r.file} under Quick Capture: ${r.line}` });
      onSaved();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  async function splitNote(): Promise<void> {
    setBusy(true);
    setSplit(undefined);
    try {
      const r = await api.splitDailyNote(date);
      setSplit(r);
      setMsg({ ok: true, text: `Split into ${r.written.length} file(s) in ${r.folder}/${r.skipped.length ? `; ${r.skipped.length} skipped` : ""}.` });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="vs-card vs-home-card" data-testid="quick-note">
      <label htmlFor={inputId} className="vs-field-label">
        Capture a line into today's note
      </label>
      <form
        className="vs-quick"
        onSubmit={(e) => {
          e.preventDefault();
          void capture();
        }}
      >
        <input
          id={inputId}
          className="vs-input"
          data-testid="quick-note-input"
          value={text}
          maxLength={QUICK_NOTE_MAX + 1}
          placeholder="e.g. call the venue about Friday"
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="vs-btn" data-testid="quick-note-save" disabled={busy}>
          Capture
        </button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="quick-note-split" disabled={busy} onClick={() => void splitNote()}>
          Split today's note
        </button>
      </form>
      {msg && (
        <p role={msg.ok ? "status" : "alert"} data-testid="quick-note-msg" style={{ margin: "6px 0 0", fontSize: 13, color: msg.ok ? "var(--text-dim)" : "var(--danger)", overflowWrap: "anywhere" }}>
          {msg.text}
        </p>
      )}
      {split && split.written.length + split.skipped.length > 0 && (
        <ul data-testid="quick-note-split-list" style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 13 }}>
          {split.written.map((w) => (
            <li key={w.file} className="mono">
              {w.file}
            </li>
          ))}
          {split.skipped.map((s) => (
            <li key={s.file} className="mono" style={{ color: "var(--text-dim)" }}>
              {s.file} — skipped: {s.reason}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
