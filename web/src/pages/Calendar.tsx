/**
 * web/src/pages/Calendar.tsx — the Calendar (wave 5, #13): a week overview
 * and an hour-rail day timeline with free gaps, read by the server through
 * the calendar MCP set in Settings → Home → Calendar (read-only), and a
 * meeting prep brief per meeting.
 *
 * Meeting text came from other people: every field is rendered as plain
 * text, never as HTML or markdown. Only the prep brief (drafted by a
 * no-tools model on the server) is markdown, and every image is removed
 * from it before rendering (the renderer never loads one either).
 */
import { useEffect, useMemo, useState } from "react";
import type { CalendarEvent, CalendarWeek, MeetingBrief } from "@shared/types";
import { api, ApiError } from "../api/client";
import { useStore } from "../store";
import { SectionIntro } from "../components/SectionIntro";
import { renderMarkdown } from "../lib/markdown";
import { clockLabel, stripImages, timelineBlocks, todayIn } from "../lib/wave5";
import { SETTINGS_PATHS as SP } from "@shared/settings-paths";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const HOUR = 3_600_000;

function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * What the prep brief does with a meeting, in plain words. A remote model
 * provider receives the title, time, location, organizer, attendee count and
 * notes; only the offline mock keeps it on this machine.
 */
export function briefPrivacyCopy(config: { providers?: Record<string, { type?: string }>; defaultProvider?: string; defaultModel?: string | null } | undefined): string {
  const name = config?.defaultProvider;
  if (!name) return `No model provider is set (${SP.ai}), so a brief cannot be drafted. The model would get no tools.`;
  const type = config?.providers?.[name]?.type;
  if (type === "mock") return "Demo AI is an offline stand-in: this meeting stays on this machine. The model gets no tools.";
  if (type === "cli") return `Provider "${name}" is an agent CLI, which is refused for meetings: it runs its own tools.`;
  const model = config?.defaultModel ? ` / ${config.defaultModel}` : "";
  return `Drafting sends this meeting's title, time, location, organizer, attendee count and notes to provider "${name}"${model}${type ? ` (${type})` : ""}. The model gets no tools.`;
}

/** The Join link for a meeting, or nothing. Only a validated https link reaches here. */
export function JoinLink({ url }: { url: string | undefined }) {
  if (!url || !/^https:\/\//i.test(url)) return null;
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  return (
    <a className="vs-btn" data-testid="calendar-join" href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" title={`Opens ${host} in a new tab`}>
      Join ({host})
    </a>
  );
}

function BriefPanel({ ev, tz }: { ev: CalendarEvent; tz: string }) {
  const config = useStore((s) => s.config);
  const [brief, setBrief] = useState<MeetingBrief | undefined>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  useEffect(() => {
    let live = true;
    setBrief(undefined);
    setErr(undefined);
    api
      .meetingBrief(ev.id)
      .then((b) => live && setBrief(b))
      .catch(() => {
        /* no stored brief yet */
      });
    return () => {
      live = false;
    };
  }, [ev.id]);
  const html = useMemo(() => (brief ? renderMarkdown(stripImages(brief.markdown)) : ""), [brief]);

  async function draft(): Promise<void> {
    setBusy(true);
    setErr(undefined);
    try {
      setBrief(await api.draftMeetingBrief(ev.id));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={`Meeting: ${ev.title}`} className="vs-card vs-home-card vs-cal-detail" data-testid="calendar-detail">
      <h3 className="vs-cal-detail-title">{ev.title}</h3>
      <p className="vs-home-dim">
        {ev.allDay ? "All day" : `${clockLabel(ev.start, tz)}–${clockLabel(ev.end, tz)}`}
        {ev.location ? ` · ${ev.location}` : ""}
        {ev.organizer ? ` · ${ev.organizer}` : ""}
        {ev.attendees ? ` · ${ev.attendees} attendee${ev.attendees === 1 ? "" : "s"}` : ""}
      </p>
      {ev.sourceId && <p className="vs-home-dim mono" data-testid="calendar-source-id">Source ID: {ev.sourceId}</p>}
      {ev.body && <pre className="vs-cal-body" data-testid="calendar-body">{ev.body}</pre>}
      <div className="vs-cie-actions">
        <button type="button" className="vs-btn" data-testid="calendar-brief" disabled={busy} onClick={() => void draft()}>
          {busy ? "Drafting…" : brief ? "Draft again" : "Draft a prep brief"}
        </button>
        <JoinLink url={ev.joinUrl} />
        <span className="vs-home-dim" data-testid="calendar-privacy">{briefPrivacyCopy(config ?? undefined)}</span>
      </div>
      {err && <div role="alert" className="vs-brief-warn">{err}</div>}
      {brief && (
        <div data-testid="calendar-brief-out">
          {brief.banners.map((b) => (
            <div key={b} role="status" className="vs-brief-warn" data-testid="calendar-brief-banner">{b}</div>
          ))}
          <div className="vs-markdown vs-cal-brief" dangerouslySetInnerHTML={{ __html: html }} />
          <p className="vs-home-dim">Drafted {new Date(brief.generatedAt).toLocaleString()} with {brief.provider}/{brief.model}.</p>
        </div>
      )}
    </section>
  );
}

export function Calendar() {
  const setSettings = useStore((s) => s.setSettings);
  const timezone = useStore((s) => s.config?.timezone ?? undefined);
  // The week shown: any date in it (YYYY-MM-DD); starts on today in the configured zone.
  const [start, setStart] = useState<string>(() => todayIn(timezone));
  const [week, setWeek] = useState<CalendarWeek | undefined>();
  const [err, setErr] = useState<{ message: string; notConfigured: boolean } | undefined>();
  const [day, setDay] = useState<string | undefined>();
  const [selected, setSelected] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let live = true;
    setLoading(true);
    api
      .calendarWeek(start)
      .then((w) => {
        if (!live) return;
        setWeek(w);
        setErr(undefined);
        // Open on today when it is in this week, else the first day with a meeting.
        const today = todayIn(w.timezone);
        setDay((cur) => (cur && w.days.some((d) => d.date === cur) ? cur : w.days.find((d) => d.date === today)?.date ?? w.days.find((d) => d.events.length)?.date ?? w.start));
      })
      .catch((e: unknown) => {
        if (!live) return;
        setWeek(undefined);
        setErr({ message: e instanceof Error ? e.message : String(e), notConfigured: e instanceof ApiError && e.status === 404 });
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [start]);

  const current = week?.days.find((d) => d.date === day);
  const tz = week?.timezone;
  const rail = useMemo(() => {
    if (!current || !week) return undefined;
    const timed = current.events.filter((e) => !e.allDay);
    const sh = Number(week.schedule.start.slice(0, 2));
    const eh = Number(week.schedule.end.slice(0, 2)) + (week.schedule.end.endsWith(":00") ? 0 : 1);
    const midnight = current.dayStart;
    // The rail spans the work hours (one hour either side), widened to whole
    // hours around any meeting outside them, within the day.
    let from = midnight + Math.max(0, sh - 1) * HOUR;
    let to = midnight + Math.min(24, eh + 1) * HOUR;
    for (const e of timed) {
      from = Math.min(from, midnight + Math.floor((e.start - midnight) / HOUR) * HOUR);
      to = Math.max(to, midnight + Math.ceil((e.end - midnight) / HOUR) * HOUR);
    }
    return { from: Math.max(midnight, from), to: Math.min(midnight + 24 * HOUR, to) };
  }, [current, week]);
  const blocks = useMemo(() => (current && rail ? timelineBlocks(current.events.filter((e) => !e.allDay), rail) : []), [current, rail]);
  const selectedEvent = current?.events.find((e) => e.id === selected) ?? week?.days.flatMap((d) => d.events).find((e) => e.id === selected);

  return (
    <section aria-label="Calendar" data-testid="calendar-view" className="vs-scroll vs-page">
      <header className="vs-page-head">
        <div>
          <h2>Calendar</h2>
          <p className="vs-home-dim">{week ? `Week of ${week.start} · ${week.count} meeting${week.count === 1 ? "" : "s"} · ${week.source.server}/${week.source.tool}` : "Your week, read from your calendar MCP server."}</p>
        </div>
        <span className="vs-topbar-spacer" />
        <div className="vs-seg" role="group" aria-label="Week">
          <button type="button" data-testid="calendar-prev" disabled={!week} onClick={() => week && setStart(addDays(week.start, -7))}>‹ Previous</button>
          <button type="button" data-testid="calendar-this" onClick={() => setStart(todayIn(timezone))}>This week</button>
          <button type="button" data-testid="calendar-next" disabled={!week} onClick={() => week && setStart(addDays(week.start, 7))}>Next ›</button>
        </div>
      </header>
      <SectionIntro view="calendar" />
      {loading && !week && !err && <p className="vs-home-dim">Reading your calendar…</p>}
      {err?.notConfigured && (
        <div className="vs-card vs-home-card vs-home-empty" data-testid="calendar-setup">
          <p>No calendar is set up yet.</p>
          <ol className="vs-cal-steps">
            <li>Add your calendar's MCP server in {SP.apps} (for example the Microsoft 365 Outlook preset) and enable it.</li>
            <li>In {SP.calendar}, pick that server and its list tool (a read tool such as list_events).</li>
          </ol>
          <button type="button" className="vs-btn" onClick={() => setSettings(true)}>Open Settings</button>
        </div>
      )}
      {err && !err.notConfigured && <div role="alert" className="vs-brief-warn" data-testid="calendar-error">{err.message}</div>}

      {week && (
        <>
          {week.truncated && <div role="status" className="vs-brief-warn">More meetings came back than the calendar setting keeps; the rest are not shown.</div>}
          <ol className="vs-cal-week" data-testid="calendar-week">
            {week.days.map((d) => (
              <li key={d.date}>
                <button type="button" className="vs-card vs-cal-day" aria-pressed={d.date === day} data-testid="calendar-day" data-date={d.date} onClick={() => { setDay(d.date); setSelected(undefined); }}>
                  <span className="vs-cal-wd">{WEEKDAYS[d.weekday - 1]}</span>
                  <span className="vs-cal-dn">{d.date.slice(8)}</span>
                  <span className="vs-home-dim vs-cal-count">{d.events.length ? `${d.events.length} meeting${d.events.length === 1 ? "" : "s"}` : "Free"}</span>
                </button>
              </li>
            ))}
          </ol>

          {current && (
            <div className="vs-cal-grid">
              <section aria-label={`Day ${current.date}`} className="vs-card vs-home-card" data-testid="calendar-dayview">
                <h3 className="vs-brief-col-head">
                  {WEEKDAYS[current.weekday - 1]} {current.date}
                  {current.free.length > 0 && <span className="vs-home-dim"> · free {current.free.map((f) => `${clockLabel(f.start, tz)}–${clockLabel(f.end, tz)}`).join(", ")}</span>}
                </h3>
                {current.events.filter((e) => e.allDay).map((e) => (
                  <button key={e.id} type="button" className="vs-chip vs-cal-allday" onClick={() => setSelected(e.id)}>All day: {e.title}</button>
                ))}
                {rail ? (
                  <div className="vs-cal-rail" data-testid="calendar-timeline" style={{ height: `${Math.max(6, (rail.to - rail.from) / HOUR) * 44}px` }}>
                    {Array.from({ length: Math.round((rail.to - rail.from) / HOUR) }, (_, i) => (
                      <span key={i} className="vs-cal-hour" style={{ top: `${(i / ((rail.to - rail.from) / HOUR)) * 100}%` }}>
                        {clockLabel(rail.from + i * HOUR, tz)}
                      </span>
                    ))}
                    {current.free.map((f) => {
                      const top = ((Math.max(f.start, rail.from) - rail.from) / (rail.to - rail.from)) * 100;
                      const h = ((Math.min(f.end, rail.to) - Math.max(f.start, rail.from)) / (rail.to - rail.from)) * 100;
                      return <span key={f.start} className="vs-cal-free" data-testid="calendar-free" style={{ top: `${top}%`, height: `${h}%` }} aria-hidden="true" />;
                    })}
                    {blocks.map((b) => {
                      const e = current.events.find((x) => x.id === b.id)!;
                      return (
                        <button
                          key={b.id}
                          type="button"
                          className="vs-cal-event"
                          data-testid="calendar-event"
                          aria-pressed={selected === b.id}
                          style={{ top: `${b.topPct}%`, height: `max(${b.heightPct}%, 22px)`, left: `calc(56px + (100% - 60px) * ${b.lane / b.lanes})`, width: `calc((100% - 60px) / ${b.lanes} - 4px)` }}
                          onClick={() => setSelected(b.id)}
                        >
                          <span className="mono">{clockLabel(e.start, tz)}</span> {e.title}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="vs-home-dim">Nothing on this day.</p>
                )}
              </section>
              {selectedEvent && tz ? (
                <BriefPanel ev={selectedEvent} tz={tz} />
              ) : (
                <section aria-label="Meetings" className="vs-card vs-home-card">
                  <h3 className="vs-brief-col-head">Meetings</h3>
                  {current.events.length === 0 ? (
                    <p className="vs-home-dim">No meetings. Pick another day.</p>
                  ) : (
                    <ul className="vs-cal-list">
                      {current.events.map((e) => (
                        <li key={e.id}>
                          <button type="button" className="vs-link" data-testid="calendar-list-event" onClick={() => setSelected(e.id)}>
                            <span className="mono">{e.allDay ? "all day" : clockLabel(e.start, tz)}</span> {e.title}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="vs-home-dim">Pick a meeting to see its details and draft a prep brief.</p>
                </section>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
