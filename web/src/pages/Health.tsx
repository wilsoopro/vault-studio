/**
 * web/src/pages/Health.tsx — Health (wave 6, #18): live checks of what Vault
 * Studio depends on, one card per probe, with a fix to copy.
 *
 * The probe list is config (Settings → Home, or "Edit probes" here), checked
 * with the shared HealthConfigSchema before it is sent. Probes are read-only
 * on the server. A fix command is only COPIED to the clipboard (copyText);
 * nothing on this page ever runs it. A fix that is an http(s) URL is shown as
 * a link with rel=noopener; anything else is plain text. Every detail line is
 * rendered as text.
 */
import { useCallback, useEffect, useState } from "react";
import { HealthConfigSchema, type HealthProbeResult, type HealthReport, type HealthStatus } from "@shared/types";
import { api } from "../api/client";
import { useStore } from "../store";
import { SectionIntro } from "../components/SectionIntro";
import { copyText } from "../lib/clipboard";
import { fixIsLink, healthTone } from "../lib/wave6";

const GLYPH: Record<HealthStatus, string> = { ok: "✓", warning: "!", error: "✕" };
const LABEL: Record<HealthStatus, string> = { ok: "OK", warning: "Warning", error: "Error" };
const CHIP: Record<HealthStatus, string> = { ok: "vs-chip vs-chip-ok", warning: "vs-chip vs-chip-warn", error: "vs-chip vs-chip-danger" };

/**
 * A probe's "why" text. The Shell isolation row's is technical (bwrap,
 * unconfined), so it sits in a closed "Learn more" fold under the plain line,
 * as the same note does in Settings. Every other row shows it as before.
 */
export function ProbeWhy({ p }: { p: Pick<HealthProbeResult, "kind" | "fix"> }) {
  if (!p.fix?.explanation) return null;
  if (p.kind !== "shell") return <p className="vs-home-dim vs-health-why">{p.fix.explanation}</p>;
  return (
    <details className="vs-health-why" data-testid="health-why-fold">
      <summary className="vs-home-dim">Learn more</summary>
      <p className="vs-home-dim" style={{ margin: "4px 0 0" }}>{p.fix.explanation}</p>
    </details>
  );
}

function ProbeCard({ p }: { p: HealthProbeResult }) {
  const [copied, setCopied] = useState<"ok" | "fail" | undefined>();
  const cmd = p.fix?.command;
  async function copy(): Promise<void> {
    if (!cmd) return;
    // Copy only: the text goes to the clipboard and is never executed.
    setCopied((await copyText(cmd)) ? "ok" : "fail");
    setTimeout(() => setCopied(undefined), 2000);
  }
  return (
    <li className={`vs-card vs-health-card vs-health-${p.status}`} data-testid="health-probe" data-status={p.status} data-id={p.id}>
      <span className="vs-health-glyph" aria-hidden="true">{GLYPH[p.status]}</span>
      <div className="vs-health-body">
        <div className="vs-health-head">
          <h3>{p.label}</h3>
          <span className={CHIP[p.status]} data-testid="health-status">{LABEL[p.status]}</span>
        </div>
        <p className="vs-health-detail" data-testid="health-detail">{p.detail}</p>
        <ProbeWhy p={p} />
        {cmd && (
          <div className="vs-health-fix">
            {fixIsLink(cmd) ? (
              <a className="vs-health-cmd mono" href={cmd} target="_blank" rel="noopener noreferrer" data-testid="health-fix-command">{cmd}</a>
            ) : (
              <code className="vs-health-cmd mono" data-testid="health-fix-command">{cmd}</code>
            )}
            <button type="button" className="vs-btn-ghost vs-btn" data-testid="health-copy-fix" onClick={() => void copy()} aria-label={`Copy the fix for ${p.label}`}>
              {copied === "ok" ? "Copied" : copied === "fail" ? "Copy failed" : fixIsLink(cmd) ? "Copy URL" : "Copy fix"}
            </button>
          </div>
        )}
      </div>
    </li>
  );
}

function ProbeEditor({ onSaved }: { onSaved: () => void }) {
  const probes = useStore((s) => s.config?.health?.probes);
  const [text, setText] = useState(() => JSON.stringify(probes ?? [], null, 2));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | undefined>();
  async function save(): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      setMsg({ ok: false, text: "That is not valid JSON." });
      return;
    }
    // The same schema the server runs, so a typo is caught before the save.
    const check = HealthConfigSchema.safeParse({ probes: parsed });
    if (!check.success) {
      const i = check.error.issues[0];
      setMsg({ ok: false, text: `Probe list: ${i ? `${i.path.join(".")} ${i.message}` : "invalid"}` });
      return;
    }
    try {
      const { config } = await api.saveHomeSettings({ health: check.data });
      useStore.setState({ config });
      setMsg({ ok: true, text: "Saved." });
      onSaved();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }
  return (
    <div className="vs-card vs-home-card" data-testid="health-editor">
      <label className="vs-field-label" htmlFor="vs-health-json">Probes (JSON; kinds: provider, mcp, cli, vault, disk)</label>
      <textarea id="vs-health-json" className="vs-textarea mono" rows={8} data-testid="health-probes-json" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="vs-mem-edit-row">
        <button type="button" className="vs-btn" data-testid="health-probes-save" onClick={() => void save()}>Save probes</button>
        {msg && <span role={msg.ok ? "status" : "alert"} className={msg.ok ? "vs-home-dim" : "vs-health-err"}>{msg.text}</span>}
      </div>
      <p className="vs-home-dim">
        Example: <span className="mono">{`[{"kind":"provider"},{"kind":"mcp","server":"my-mail"},{"kind":"disk","path":"/data","warnBelowPct":15}]`}</span>. Every probe only reads; none runs a command.
      </p>
    </div>
  );
}

export function Health() {
  const [report, setReport] = useState<HealthReport | undefined>();
  const [err, setErr] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    api
      .healthProbes()
      .then((r) => {
        setReport(r);
        setErr(undefined);
      })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const tone = report ? healthTone(report.summary) : undefined;
  return (
    <section aria-label="Health" data-testid="health-view" className="vs-scroll vs-page">
      <header className="vs-page-head">
        <div>
          <h2>Health</h2>
          <p className="vs-home-dim">
            {report ? `Probed in ${(report.elapsedMs / 1000).toFixed(2)} s · ${new Date(report.generatedAt).toLocaleTimeString()}` : "Running the probes…"}
          </p>
        </div>
        <span className="vs-topbar-spacer" />
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="health-edit" aria-expanded={editing} onClick={() => setEditing(!editing)}>
          {editing ? "Close editor" : "Edit probes"}
        </button>
        <button type="button" className="vs-btn" data-testid="health-rerun" disabled={loading} onClick={load}>
          {loading ? "Probing…" : "Re-run probes"}
        </button>
      </header>
      <SectionIntro view="health" />
      {err && <div role="alert" className="vs-brief-warn">{err}</div>}
      {editing && <ProbeEditor onSaved={load} />}
      {report && (
        <div className="vs-health-summary" data-testid="health-summary" data-tone={tone}>
          <span className="vs-chip vs-chip-ok" data-testid="health-count-ok">{GLYPH.ok} {report.summary.ok} OK</span>
          <span className="vs-chip vs-chip-warn" data-testid="health-count-warning">{GLYPH.warning} {report.summary.warning} warning{report.summary.warning === 1 ? "" : "s"}</span>
          <span className="vs-chip vs-chip-danger" data-testid="health-count-error">{GLYPH.error} {report.summary.error} error{report.summary.error === 1 ? "" : "s"}</span>
        </div>
      )}
      {report && (
        <ul className="vs-health-list">
          {report.probes.map((p) => <ProbeCard key={p.id} p={p} />)}
        </ul>
      )}
    </section>
  );
}
