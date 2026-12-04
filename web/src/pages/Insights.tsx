/**
 * web/src/pages/Insights.tsx — Insights (wave 3, #11): what you keep asking
 * your AI assistants, from the first prompt of each session in their local
 * histories (Kiro CLI, Claude Code, Codex, Gemini).
 *
 * Shows: sessions per assistant (bars), repeated asks, recurring themes, and
 * skill candidates with their SKILL.md draft. "Save as skill proposal"
 * STAGES an evolve proposal; nothing is live until you Accept it under
 * Lessons → Evolve. The scan footer says how much was read and whether a
 * limit (files, bytes, time) stopped it. Prompt text is rendered as text.
 */
import { useEffect, useState } from "react";
import type { InsightsReport } from "@shared/types";
import { api } from "../api/client";
import { useStore } from "../store";
import { SectionIntro } from "../components/SectionIntro";

const RANGES: { days: number; label: string }[] = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 3650, label: "All time" },
];
const SOURCE_LABELS: Record<string, string> = { kiro: "Kiro CLI", claude: "Claude Code", codex: "Codex", gemini: "Gemini CLI" };

export function Insights() {
  const setLessons = useStore((s) => s.setLessons);
  const [days, setDays] = useState(30);
  const [report, setReport] = useState<InsightsReport | undefined>();
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  const [saved, setSaved] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | undefined>();

  useEffect(() => {
    let live = true;
    setLoading(true);
    api
      .getInsights(days)
      .then((r) => { if (live) { setReport(r); setErr(undefined); } })
      .catch((e: unknown) => { if (live) setErr(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [days]);

  async function save(name: string): Promise<void> {
    try {
      const r = await api.saveInsightSkill(name, days);
      setSaved((s) => ({ ...s, [name]: r.existing ? "Already staged" : "Staged for review" }));
    } catch (e) {
      setSaved((s) => ({ ...s, [name]: e instanceof Error ? e.message : String(e) }));
    }
  }

  const max = Math.max(1, ...Object.values(report?.bySource ?? {}));
  return (
    <section aria-label="Insights" data-testid="insights-view" className="vs-scroll vs-page">
      <header className="vs-page-head">
        <div>
          <h2>Insights</h2>
          <p className="vs-home-dim">From the first message of each session in your assistants' local histories. Read-only.</p>
        </div>
        <span className="vs-topbar-spacer" />
        <div className="vs-seg" role="group" aria-label="Time range">
          {RANGES.map((r) => (
            <button key={r.days} type="button" aria-pressed={days === r.days} data-testid={`insights-range-${r.days}`} onClick={() => setDays(r.days)}>
              {r.label}
            </button>
          ))}
        </div>
      </header>
      <SectionIntro view="insights" />
      {err && <div role="alert" className="vs-brief-warn">{err}</div>}
      {loading && !report && <p className="vs-home-dim">Reading histories…</p>}

      {report && (
        <>
          <div className="vs-ins-grid">
            <section aria-label="Sessions per assistant" className="vs-card vs-home-card" data-testid="insights-sources">
              <h3 className="vs-brief-col-head">Where you work <span className="vs-home-dim mono">{report.total} sessions</span></h3>
              {report.total === 0 ? (
                <p className="vs-home-dim">No sessions in this range.</p>
              ) : (
                <ul className="vs-ins-bars">
                  {Object.entries(report.bySource)
                    .sort((a, b) => b[1] - a[1])
                    .map(([src, n]) => (
                      <li key={src}>
                        <span>{SOURCE_LABELS[src] ?? src}</span>
                        <span className="vs-ins-bar" aria-hidden="true"><span style={{ width: `${(n / max) * 100}%` }} /></span>
                        <span className="mono">{n}</span>
                      </li>
                    ))}
                </ul>
              )}
            </section>
            <section aria-label="Themes" className="vs-card vs-home-card" data-testid="insights-themes">
              <h3 className="vs-brief-col-head">Recurring themes</h3>
              {report.themes.length === 0 ? (
                <p className="vs-home-dim">Not enough sessions yet.</p>
              ) : (
                <div className="vs-brain-tags">
                  {report.themes.map((t) => (
                    <span key={t.term} className="vs-chip">{t.term} <span className="vs-home-dim">{t.count}</span></span>
                  ))}
                </div>
              )}
            </section>
          </div>

          <section aria-label="Repeated asks" className="vs-card vs-home-card" data-testid="insights-repeated">
            <h3 className="vs-brief-col-head">What you keep asking</h3>
            {report.repeated.length === 0 ? (
              <p className="vs-home-dim">Nothing repeated in this range.</p>
            ) : (
              <ol className="vs-ins-repeated">
                {report.repeated.map((r) => (
                  <li key={r.stem} data-testid="insights-repeat">
                    <span className="vs-chip vs-ins-count">{r.count}×</span>
                    <span className="vs-ins-ask">{r.example}</span>
                    <span className="vs-home-dim vs-ins-src">{r.sources.map((s) => SOURCE_LABELS[s] ?? s).join(", ")}</span>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section aria-label="Skill candidates" data-testid="insights-skills">
            <h3 className="vs-brief-col-head">Skill candidates <span className="vs-home-dim mono">asked 3+ times</span></h3>
            {report.skillCandidates.length === 0 ? (
              <p className="vs-home-dim">No ask repeats often enough to suggest a skill yet.</p>
            ) : (
              <ul className="vs-ins-skills">
                {report.skillCandidates.map((c) => (
                  <li key={c.name} className="vs-card vs-ins-skill" data-testid="insights-skill" data-skill={c.name}>
                    <div className="vs-ins-skill-head">
                      <strong className="mono">{c.name}</strong>
                      <span className="vs-chip">{c.occurrences}×</span>
                    </div>
                    <p className="vs-home-dim">{c.description}</p>
                    <div className="vs-cie-actions">
                      <button type="button" className="vs-btn" data-testid="insights-save-skill" disabled={Boolean(saved[c.name])} onClick={() => void save(c.name)}>
                        Save as skill proposal
                      </button>
                      <button type="button" className="vs-btn-ghost vs-btn" aria-expanded={open === c.name} onClick={() => setOpen(open === c.name ? undefined : c.name)}>
                        {open === c.name ? "Hide draft" : "Show draft"}
                      </button>
                      {saved[c.name] && (
                        <span role="status" className="vs-home-dim" data-testid="insights-saved">
                          {saved[c.name]} ·{" "}
                          <button type="button" className="vs-link" style={{ background: "none", border: "none", font: "inherit", padding: 0 }} onClick={() => setLessons(true)}>
                            review in Lessons
                          </button>
                        </span>
                      )}
                    </div>
                    {open === c.name && <pre className="vs-ins-draft">{c.skillMarkdown}</pre>}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <p className="vs-home-dim vs-ins-foot" data-testid="insights-scan">
            Read {report.scan.files} file{report.scan.files === 1 ? "" : "s"} ({Math.round(report.scan.bytesRead / 1024)} KB, first part of each only) in {report.scan.ms} ms
            {report.scan.skipped ? `; ${report.scan.skipped} unreadable skipped` : ""}
            {report.scan.truncated ? "; stopped at a limit, so the newest sessions are shown" : ""}. Folders:{" "}
            {report.scan.sources.map((s) => `${SOURCE_LABELS[s.source] ?? s.source}${s.present ? "" : " (not found)"}`).join(", ")}.
          </p>
        </>
      )}
    </section>
  );
}
