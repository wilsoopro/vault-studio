/**
 * web/src/pages/Sessions.tsx — Sessions (wave 5, #12): how much time you
 * spend with your AI assistants (Kiro CLI, Claude Code, Codex, Gemini),
 * read from their local histories by the server (bounded, read-only).
 *
 * Shows: total / inside / outside work-hours tiles, one bar per day split
 * into inside and outside the schedule (Settings → Home), a weekday x hour
 * heat map, minutes per assistant, and the newest sessions. Session titles
 * are the first prompt and are rendered as text only.
 */
import { useEffect, useState } from "react";
import type { SessionHistoryRow, SessionsHistoryCalendar } from "@shared/types";
import { api } from "../api/client";
import { useStore } from "../store";
import { SectionIntro } from "../components/SectionIntro";
import { clockLabel, formatMinutes, heatLevel, todayIn } from "../lib/wave5";

const RANGES = [7, 14, 30];
const SOURCE_LABELS: Record<string, string> = { kiro: "Kiro CLI", claude: "Claude Code", codex: "Codex", gemini: "Gemini CLI" };
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "7 Oct" in the report's timezone. */
function dayLabel(ts: number, tz: string): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: tz }).format(new Date(ts));
}

function Stat({ label, value, sub, testid }: { label: string; value: string; sub?: string; testid?: string }) {
  return (
    <div className="vs-brain-stat" {...(testid ? { "data-testid": testid } : {})}>
      <span className="vs-brain-stat-value">{value}</span>
      <span>{label}</span>
      {sub && <span className="vs-home-dim" style={{ margin: 0 }}>{sub}</span>}
    </div>
  );
}

export function Sessions() {
  const timezone = useStore((s) => s.config?.timezone ?? undefined);
  const [days, setDays] = useState(7);
  const [cal, setCal] = useState<SessionsHistoryCalendar | undefined>();
  const [recent, setRecent] = useState<SessionHistoryRow[]>([]);
  const [err, setErr] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let live = true;
    setLoading(true);
    // The window ends today in the configured zone (else this browser's).
    const end = todayIn(timezone);
    Promise.all([api.sessionsCalendar(days, end), api.sessionsRecent(days, 20, end)])
      .then(([c, r]) => {
        if (!live) return;
        setCal(c);
        setRecent(r.sessions);
        setErr(undefined);
      })
      .catch((e: unknown) => live && setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [days, timezone]);

  const total = cal ? cal.totals.insideMin + cal.totals.outsideMin : 0;
  const dayMax = Math.max(1, ...(cal?.buckets.map((b) => b.insideMin + b.outsideMin) ?? [1]));
  const heatMax = Math.max(0, ...(cal?.hourHeat.flat() ?? [0]));
  const sourceMax = Math.max(1, ...(cal?.bySource.map((s) => s.minutes) ?? [1]));

  return (
    <section aria-label="Sessions" data-testid="sessions-view" className="vs-scroll vs-page">
      <header className="vs-page-head">
        <div>
          <h2>Sessions</h2>
          <p className="vs-home-dim">AI time from your assistants' local histories, split by your work hours. Read-only.</p>
        </div>
        <span className="vs-topbar-spacer" />
        <div className="vs-seg" role="group" aria-label="Time range">
          {RANGES.map((d) => (
            <button key={d} type="button" aria-pressed={days === d} data-testid={`sessions-range-${d}`} onClick={() => setDays(d)}>
              {d} days
            </button>
          ))}
        </div>
      </header>
      <SectionIntro view="sessions" />
      {err && <div role="alert" className="vs-brief-warn">{err}</div>}
      {loading && !cal && <p className="vs-home-dim">Reading histories…</p>}

      {cal && (
        <>
          <div className="vs-brain-stats" data-testid="sessions-stats">
            <Stat label="AI time" value={formatMinutes(total)} sub={`last ${cal.days} days`} testid="sessions-total" />
            <Stat label="Inside work hours" value={formatMinutes(cal.totals.insideMin)} sub={`${cal.schedule.start}-${cal.schedule.end}`} testid="sessions-inside" />
            <Stat label="Outside work hours" value={formatMinutes(cal.totals.outsideMin)} sub={total ? `${Math.round((cal.totals.outsideMin / total) * 100)}% of the time` : undefined} testid="sessions-outside" />
            <Stat label="Sessions" value={String(cal.totals.sessions)} sub={cal.timezone} />
          </div>

          <section aria-label="Minutes per day" className="vs-card vs-home-card" data-testid="sessions-days">
            <h3 className="vs-brief-col-head">
              Minutes per day <span className="vs-home-dim"><span className="vs-ses-key vs-ses-in" /> inside <span className="vs-ses-key vs-ses-out" /> outside</span>
            </h3>
            <ol className="vs-ses-days">
              {cal.buckets.map((b) => {
                const sum = b.insideMin + b.outsideMin;
                return (
                  <li key={b.date} data-testid="sessions-day" data-date={b.date} title={`${b.date}: ${formatMinutes(b.insideMin)} inside, ${formatMinutes(b.outsideMin)} outside`}>
                    <span className="vs-ses-col" aria-hidden="true">
                      <span className="vs-ses-out" style={{ height: `${(b.outsideMin / dayMax) * 100}%` }} />
                      <span className="vs-ses-in" style={{ height: `${(b.insideMin / dayMax) * 100}%` }} />
                    </span>
                    <span className="mono vs-ses-val">{sum ? formatMinutes(sum) : "–"}</span>
                    <span className="vs-home-dim vs-ses-date">{b.date.slice(5)}</span>
                    <span className="vs-sr-only">{`${b.date}: ${b.insideMin} minutes inside, ${b.outsideMin} outside work hours`}</span>
                  </li>
                );
              })}
            </ol>
          </section>

          <div className="vs-ins-grid">
            <section aria-label="When you use AI" className="vs-card vs-home-card" data-testid="sessions-heat">
              <h3 className="vs-brief-col-head">When in the week <span className="vs-home-dim mono">hour of day</span></h3>
              <div className="vs-ses-heat" role="table" aria-label="Minutes by weekday and hour">
                {cal.hourHeat.map((row, d) => (
                  <div key={d} className="vs-ses-heat-row" role="row">
                    <span className="vs-home-dim vs-ses-heat-day" role="rowheader">{WEEKDAYS[d]}</span>
                    {row.map((m, h) => (
                      <span key={h} role="cell" className={`vs-ses-cell vs-ses-l${heatLevel(m, heatMax)}`} title={`${WEEKDAYS[d]} ${String(h).padStart(2, "0")}:00 — ${formatMinutes(m)}`} aria-label={`${WEEKDAYS[d]} ${h}:00 ${m} minutes`} />
                    ))}
                  </div>
                ))}
                <div className="vs-ses-heat-row vs-home-dim" aria-hidden="true">
                  <span className="vs-ses-heat-day" />
                  {Array.from({ length: 24 }, (_, h) => (
                    <span key={h} className="vs-ses-hour">{h % 6 === 0 ? h : ""}</span>
                  ))}
                </div>
              </div>
            </section>
            <section aria-label="Per assistant" className="vs-card vs-home-card" data-testid="sessions-sources">
              <h3 className="vs-brief-col-head">Per assistant</h3>
              {cal.bySource.length === 0 ? (
                <p className="vs-home-dim">No timed sessions in this range.</p>
              ) : (
                <ul className="vs-ins-bars vs-ses-bars">
                  {cal.bySource.map((s) => (
                    <li key={s.source}>
                      <span>{SOURCE_LABELS[s.source] ?? s.source}</span>
                      <span className="vs-ins-bar" aria-hidden="true"><span style={{ width: `${(s.minutes / sourceMax) * 100}%` }} /></span>
                      <span className="mono">{formatMinutes(s.minutes)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <section aria-label="Recent sessions" className="vs-card vs-home-card" data-testid="sessions-recent">
            <h3 className="vs-brief-col-head">Recent sessions</h3>
            {recent.length === 0 ? (
              <p className="vs-home-dim">No sessions in this range.</p>
            ) : (
              <ul className="vs-ses-recent">
                {recent.map((s, i) => (
                  <li key={`${s.source}-${s.start}-${i}`} data-testid="sessions-recent-row">
                    <span className="vs-chip">{SOURCE_LABELS[s.source] ?? s.source}</span>
                    <span className="vs-ses-title">{s.title || "(no prompt text)"}</span>
                    <span className="vs-home-dim mono">
                      {dayLabel(s.start, cal.timezone)} {clockLabel(s.start, cal.timezone)} · {formatMinutes(s.minutes)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <p className="vs-home-dim vs-ins-foot" data-testid="sessions-scan">
            Read {cal.scan.files} file{cal.scan.files === 1 ? "" : "s"} ({Math.round(cal.scan.bytesRead / 1024)} KB: the start and end of each only) in {cal.scan.ms} ms
            {cal.scan.untimed ? `; ${cal.scan.untimed} without timestamps` : ""}
            {cal.scan.skipped ? `; ${cal.scan.skipped} unreadable skipped` : ""}
            {cal.scan.truncated ? "; stopped at a limit, so only the newest sessions count" : ""}. One session counts at most 10 hours.
          </p>
        </>
      )}
    </section>
  );
}
