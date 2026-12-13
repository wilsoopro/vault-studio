/**
 * web/src/pages/Cli.tsx — the CLI panel (wave 6, #20): one command at a time,
 * streamed from the server, with Save to vault.
 *
 * The input line is split into an ARGV here (lib/wave6.ts splitArgv: quotes
 * group words, nothing is expanded) and sent as an array: there is no shell.
 * Only when Settings → Home → CLI panel allows shell strings does a "Shell
 * string" mode appear, and then Run never runs it straight away: the server
 * answers with an approval card for that exact string, and only "Run this
 * once" on the card runs it (no approval mode or YOLO grant skips the card).
 *
 * Output arrives redacted and capped; it is rendered as text (<pre>), never
 * as HTML. Save writes the server's own copy of the run into the vault.
 */
import { useEffect, useRef, useState } from "react";
import type { CliRunEvent, CliRunSummary, CliShellApproval } from "@shared/types";
import { api, ApiError } from "../api/client";
import { useStore } from "../store";
import { SectionIntro } from "../components/SectionIntro";
import { splitArgv } from "../lib/wave6";
import { SETTINGS_PATHS as SP } from "@shared/settings-paths";

interface Line {
  kind: "stdout" | "stderr" | "notice";
  text: string;
}

export function Cli() {
  const cliPanel = useStore((s) => s.config?.cliPanel);
  const vaultSet = useStore((s) => Boolean(s.config?.vault));
  const [line, setLine] = useState("");
  const [cwd, setCwd] = useState("");
  const [mode, setMode] = useState<"argv" | "shell">("argv");
  const [lines, setLines] = useState<Line[]>([]);
  const [running, setRunning] = useState(false);
  const [end, setEnd] = useState<Extract<CliRunEvent, { type: "end" }> | undefined>();
  const [header, setHeader] = useState<string | undefined>();
  const [err, setErr] = useState<string | undefined>();
  const [approval, setApproval] = useState<CliShellApproval | undefined>();
  const [saved, setSaved] = useState<string | undefined>();
  const [runs, setRuns] = useState<CliRunSummary[]>([]);
  const abort = useRef<AbortController | undefined>(undefined);
  const outRef = useRef<HTMLPreElement>(null);

  const allowShell = cliPanel?.allowShell === true && (cliPanel?.programs.length ?? 0) === 0;
  const split = mode === "argv" && line.trim() ? splitArgv(line) : undefined;

  useEffect(() => {
    api.listCliRuns().then(setRuns).catch(() => setRuns([]));
  }, [end]);
  useEffect(() => {
    if (!allowShell && mode === "shell") setMode("argv");
  }, [allowShell, mode]);
  useEffect(() => {
    outRef.current?.scrollTo({ top: outRef.current.scrollHeight });
  }, [lines]);

  async function start(body: { argv: string[]; cwd?: string } | { shell: string; cwd?: string } | { approval: string }): Promise<void> {
    setErr(undefined);
    setSaved(undefined);
    const ac = new AbortController();
    abort.current = ac;
    setRunning(true);
    try {
      const r = await api.cliRun(
        body,
        (ev) => {
          if (ev.type === "start") {
            setLines([]);
            setEnd(undefined);
            setHeader(`${ev.shell ? "sh: " : "$ "}${ev.shell ? ev.argv[0] : ev.argv.join(" ")}   (in ${ev.cwd})`);
          } else if (ev.type === "out") setLines((l) => [...l, { kind: ev.stream, text: ev.text }]);
          else if (ev.type === "notice") setLines((l) => [...l, { kind: "notice", text: `[${ev.text}]\n` }]);
          else if (ev.type === "end") setEnd(ev);
        },
        ac.signal,
      );
      if (!r.streamed) {
        if (r.status === 428 && r.body.approval) setApproval(r.body.approval);
        else setErr(r.body.reason ? `Refused: ${r.body.reason}` : (r.body.error ?? `HTTP ${r.status}`));
      }
    } catch (e) {
      // An abort is the Stop button: the server kills the run when we hang up.
      if (!(e instanceof DOMException && e.name === "AbortError")) setErr(e instanceof Error ? e.message : String(e));
      else setLines((l) => [...l, { kind: "notice", text: "[stopped]\n" }]);
    } finally {
      setRunning(false);
      abort.current = undefined;
    }
  }

  function run(): void {
    const where = cwd.trim() ? { cwd: cwd.trim() } : {};
    if (mode === "shell") {
      if (!line.trim()) return;
      void start({ shell: line, ...where });
      return;
    }
    if (!split || "error" in split) {
      setErr(split && "error" in split ? split.error : "Type a command first.");
      return;
    }
    void start({ argv: split.argv, ...where });
  }

  async function save(runId: string): Promise<void> {
    try {
      const r = await api.saveCliRun(runId);
      setSaved(`Saved to ${r.file} in your vault.`);
    } catch (e) {
      setSaved(e instanceof ApiError && e.status === 409 ? "That file already exists in the vault." : e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section aria-label="CLI" data-testid="cli-view" className="vs-scroll vs-page">
      <header className="vs-page-head">
        <div>
          <h2>CLI</h2>
          <p className="vs-home-dim">
            One command at a time, no shell, inside your workspace. Up to {cliPanel?.timeoutSec ?? 60} s and {cliPanel?.maxOutputKb ?? 256} KB of output
            {cliPanel?.programs.length ? `; allowed programs: ${cliPanel.programs.join(", ")}` : ""}.
          </p>
        </div>
      </header>
      <SectionIntro view="cli" />
      <form
        className="vs-card vs-home-card vs-cli-form"
        aria-label="Run a command"
        onSubmit={(e) => {
          e.preventDefault();
          run();
        }}
      >
        {allowShell && (
          <div className="vs-seg" role="group" aria-label="Input mode">
            <button type="button" aria-pressed={mode === "argv"} data-testid="cli-mode-argv" onClick={() => setMode("argv")}>Command (argv)</button>
            <button type="button" aria-pressed={mode === "shell"} data-testid="cli-mode-shell" onClick={() => setMode("shell")}>Shell string (asks every time)</button>
          </div>
        )}
        <div className="vs-cli-row">
          <span className="vs-cli-prompt mono" aria-hidden="true">{mode === "shell" ? "sh" : "$"}</span>
          <input
            className="vs-input mono"
            aria-label={mode === "shell" ? "Shell string" : "Command"}
            data-testid="cli-input"
            placeholder={mode === "shell" ? "e.g. ls -la | head  (you approve it before it runs)" : "e.g. git status --short"}
            value={line}
            maxLength={4000}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(e) => setLine(e.target.value)}
          />
          {running ? (
            <button type="button" className="vs-btn vs-btn-danger" data-testid="cli-stop" onClick={() => abort.current?.abort()}>Stop</button>
          ) : (
            <button type="submit" className="vs-btn" data-testid="cli-run" disabled={!line.trim()}>Run</button>
          )}
        </div>
        <input className="vs-input mono" aria-label="Folder (inside a workspace root)" data-testid="cli-cwd" placeholder="Blank = your first workspace folder" value={cwd} onChange={(e) => setCwd(e.target.value)} />
        {split && "warning" in split && split.warning && <p className="vs-home-dim" data-testid="cli-warning">{split.warning}</p>}
      </form>

      {approval && (
        <div className="vs-card vs-home-card vs-cli-approval" role="alertdialog" aria-label="Approve this shell string" data-testid="cli-approval">
          <strong>Run this shell string once?</strong>
          <pre className="vs-svc-log mono" data-testid="cli-approval-command">{approval.command}</pre>
          <p className="vs-home-dim">In {approval.cwd}. This approval is for this exact text, works once, and expires at {new Date(approval.expiresAt).toLocaleTimeString()}.</p>
          <div className="vs-mem-edit-row">
            <button
              type="button"
              className="vs-btn"
              data-testid="cli-approve"
              onClick={() => {
                const id = approval.id;
                setApproval(undefined);
                void start({ approval: id });
              }}
            >
              Run this once
            </button>
            <button type="button" className="vs-btn-ghost vs-btn" data-testid="cli-approval-cancel" onClick={() => setApproval(undefined)}>Cancel</button>
          </div>
        </div>
      )}

      {err && <div role="alert" className="vs-brief-warn" data-testid="cli-error">{err}</div>}

      {(header || lines.length > 0) && (
        <div className="vs-card vs-cli-term">
          {header && <div className="vs-cli-header mono">{header}</div>}
          <pre className="vs-cli-out mono" data-testid="cli-output" ref={outRef} tabIndex={0} aria-label="Command output">
            {lines.map((l, i) => (
              <span key={i} className={l.kind === "stderr" ? "vs-cli-stderr" : l.kind === "notice" ? "vs-cli-notice" : undefined}>{l.text}</span>
            ))}
          </pre>
          <div className="vs-cli-foot">
            <span data-testid="cli-status" className="vs-home-dim">
              {running ? "running…" : end ? `${end.timedOut ? "timed out" : end.code === null ? `stopped (${end.signal ?? "signal"})` : `exit ${end.code}`} · ${end.durationMs} ms${end.truncated ? " · output truncated" : ""}` : ""}
            </span>
            <span className="vs-topbar-spacer" />
            {end && (
              <button type="button" className="vs-btn-ghost vs-btn" data-testid="cli-save" disabled={!vaultSet} title={vaultSet ? "Save this run into your vault" : `Set a vault folder in ${SP.notes} first`} onClick={() => void save(end.runId)}>
                Save to vault
              </button>
            )}
          </div>
          {saved && <p className="vs-home-dim" role="status" data-testid="cli-saved">{saved}</p>}
        </div>
      )}

      {runs.length > 0 && (
        <div className="vs-card vs-home-card">
          <h3 className="vs-cli-h3">Recent runs (kept in memory, not on disk)</h3>
          <ul className="vs-ses-recent" data-testid="cli-runs">
            {runs.map((r) => (
              <li key={r.runId}>
                <span className="mono vs-ses-title">{r.shell ? `sh: ${r.argv[0]}` : r.argv.join(" ")}</span>
                <span className="vs-home-dim">{r.timedOut ? "timed out" : `exit ${r.code ?? "?"}`} · {new Date(r.startedAt).toLocaleTimeString()}</span>
                <button type="button" className="vs-btn-ghost vs-btn" disabled={!vaultSet} onClick={() => void save(r.runId)}>Save</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
