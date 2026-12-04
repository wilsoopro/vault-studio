/**
 * web/src/components/BriefList.tsx — the Daily brief's tracked list: every
 * item stays until you close it, ranked by your VIPs, topics and mutes, with
 * Got it / Snooze / Move to / Reopen and Undo. Also the sign-in hold banner
 * and "Send summary to my Slack DM".
 *
 * The same list is shown in three places: Inbox → Today, this component on
 * the Daily brief page, and the Home Daily brief card (`variant="card"`).
 * An action in any place updates the one list.
 *
 * Every text field came from mail (or a model reading it): React renders it
 * as text. Nothing here sends mail; the only post is the summary to the
 * self-DM you set in Settings → Home → Daily brief.
 */
import { useCallback, useEffect, useState } from "react";
import { BRIEF_SECTIONS, BRIEF_SECTION_LABEL, BRIEF_STREAM, type BriefListView, type BriefProfile, type BriefRanked, type BriefSection } from "@shared/types";
import { api } from "../api/client";
import { useStreamNudges } from "./ops";

/** YYYY-MM-DD in the browser's zone, `days` from today. */
function dayFromToday(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
/** Next Monday (never today). */
function nextMonday(): string {
  const dow = new Date().getDay(); // 0 Sunday
  return dayFromToday(((8 - dow) % 7) || 7);
}

/** The profile as editable lines: "email [2]", "topic [high]", "mute". */
export function profileToText(p: BriefProfile): { vips: string; topics: string; mutes: string } {
  return {
    vips: p.vips.map((v) => (v.tier === 2 ? `${v.email} 2` : v.email)).join("\n"),
    topics: p.topics.map((t) => (t.priority === "high" ? `${t.name} !` : t.name)).join("\n"),
    mutes: p.mutes.join("\n"),
  };
}
export function textToProfile(t: { vips: string; topics: string; mutes: string }): BriefProfile {
  const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);
  return {
    vips: lines(t.vips).map((l) => {
      const [email = "", tier] = l.split(/\s+/);
      return { email: email.toLowerCase(), tier: tier === "2" ? 2 : 1 };
    }),
    topics: lines(t.topics).map((l) => (l.endsWith("!") ? { name: l.slice(0, -1).trim(), priority: "high" as const } : { name: l, priority: "normal" as const })),
    mutes: lines(t.mutes).map((l) => l.toLowerCase()),
  };
}

function Row({ item, busy, act }: { item: BriefRanked; busy: boolean; act: (id: string, body: Parameters<typeof api.briefAct>[1]) => void }) {
  const closed = item.status !== "open";
  return (
    <li className="vs-card vs-brief-item" data-testid={`brief-tracked-${item.id}`} data-priority={item.priority}>
      <div className="vs-brief-item-head">
        <span className="vs-brief-from">{item.from}</span>
        {item.vip && <span className="vs-chip vs-chip-ok">VIP</span>}
        {item.origin === "slack-dm" && <span className="vs-chip">DM</span>}
        {item.origin === "slack-mention" && <span className="vs-chip">Mention</span>}
        {item.origin === "slack-thread" && <span className="vs-chip">Thread</span>}
        {item.topic && <span className="vs-chip">{item.topic}</span>}
        <span className="vs-chip">P{item.priority}</span>
        <span className="vs-topbar-spacer" />
        {item.status === "snoozed" && item.snoozeUntil && <span className="vs-home-dim mono">until {item.snoozeUntil}</span>}
      </div>
      <div className="vs-brief-subject">{item.subject}</div>
      <p className="vs-brief-note vs-home-dim" data-testid="brief-tracked-reason">{item.reason}</p>
      {item.note && <p className="vs-brief-note">{item.note}</p>}
      <div className="vs-brief-actions">
        {closed ? (
          <button type="button" className="vs-btn-ghost vs-btn" disabled={busy} onClick={() => act(item.id, { action: "reopen" })}>Reopen</button>
        ) : (
          <>
            <button type="button" className="vs-btn" disabled={busy} data-testid="brief-gotit" onClick={() => act(item.id, { action: "done" })}>Got it</button>
            <button type="button" className="vs-btn-ghost vs-btn" disabled={busy} onClick={() => act(item.id, { action: "snooze", until: dayFromToday(1) })}>Snooze to tomorrow</button>
            <button type="button" className="vs-btn-ghost vs-btn" disabled={busy} onClick={() => act(item.id, { action: "snooze", until: nextMonday() })}>Snooze to Monday</button>
            <select
              className="vs-select"
              aria-label="Move to"
              disabled={busy}
              value={item.sectionOverride ?? ""}
              onChange={(e) => act(item.id, { action: "move", section: e.target.value as BriefSection | "" })}
            >
              <option value="">Move to: automatic</option>
              {BRIEF_SECTIONS.map((s) => (
                <option key={s} value={s}>Move to: {BRIEF_SECTION_LABEL[s]}</option>
              ))}
            </select>
          </>
        )}
      </div>
    </li>
  );
}

/** `card` is the Home glance: the same rows and actions, without the profile editor. */
export function BriefList({ variant = "page", showHold = true }: { variant?: "page" | "card"; showHold?: boolean }) {
  const [view, setView] = useState<BriefListView>();
  const [err, setErr] = useState<string>();
  const [msg, setMsg] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [profileText, setProfileText] = useState<{ vips: string; topics: string; mutes: string }>();

  const load = useCallback(() => {
    api.briefList().then((v) => { setView(v); setErr(undefined); }).catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  }, []);
  useEffect(load, [load]);
  useStreamNudges(BRIEF_STREAM, load);
  useEffect(() => { if (view && !profileText) setProfileText(profileToText(view.profile)); }, [view, profileText]);

  async function run(p: Promise<BriefListView>, done?: string): Promise<void> {
    setBusy(true);
    setMsg(undefined);
    try {
      setView(await p);
      if (done) setMsg(done);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const act = (id: string, body: Parameters<typeof api.briefAct>[1]) => void run(api.briefAct(id, body));

  async function sendSummary(): Promise<void> {
    setBusy(true);
    setMsg(undefined);
    try {
      await api.briefSendSummary();
      setMsg("Sent to your Slack DM.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (err) return <div role="alert" className="vs-brief-warn">Your list could not load: {err}</div>;
  if (!view) return null;
  const open = view.sections.reduce((n, s) => n + s.items.length, 0);
  return (
    <section aria-label="Your list" data-testid="brief-list" data-variant={variant} style={{ marginBottom: variant === "card" ? 0 : 16 }}>
      {showHold && view.hold && (
        <div role="alert" className="vs-brief-warn" data-testid="brief-hold">
          <strong>Today's summary is held: a sign-in expired.</strong> {view.hold.fix}, outside Vault Studio. Vault Studio tries again every 10 minutes
          ({view.hold.attempts} attempt{view.hold.attempts === 1 ? "" : "s"} so far) and posts the summary once it works.
        </div>
      )}
      <div className="vs-brief-item-head" style={{ marginBottom: 8 }}>
        {variant === "page" && <h3 className="vs-brief-col-head" style={{ margin: 0 }}>Your list <span className="vs-chip">{open}</span></h3>}
        {variant === "card" && <span className="vs-home-dim">Same list as Inbox → Today <span className="vs-chip">{open}</span></span>}
        {view.muted > 0 && <span className="vs-home-dim">{view.muted} muted</span>}
        <span className="vs-topbar-spacer" />
        {view.canUndo && <button type="button" className="vs-btn-ghost vs-btn" disabled={busy} data-testid="brief-undo" onClick={() => void run(api.briefUndo(), "Undone.")}>Undo</button>}
        {view.digest.enabled && (
          <button type="button" className="vs-btn-ghost vs-btn" disabled={busy || !view.digest.ready} title={view.digest.problem ?? "Posts your list to your own Slack DM"} data-testid="brief-send-summary" onClick={() => void sendSummary()}>
            Send summary to my Slack DM
          </button>
        )}
      </div>
      {msg && <p role="status" className="vs-home-dim">{msg}</p>}
      {open === 0 && <p className="vs-home-dim">Nothing open. New mail joins this list each time the Daily brief runs.</p>}
      {view.sections.filter((s) => s.items.length > 0).map((s) => (
        <div key={s.id} data-testid={`brief-section-${s.id}`}>
          <h4 className="vs-brief-col-head">{s.label} <span className="vs-chip">{s.items.length}</span></h4>
          <ul className="vs-brief-list">{s.items.map((i) => <Row key={i.id} item={i} busy={busy} act={act} />)}</ul>
        </div>
      ))}
      {view.snoozed.length > 0 && (
        <details><summary>Snoozed ({view.snoozed.length})</summary><ul className="vs-brief-list">{view.snoozed.map((i) => <Row key={i.id} item={i} busy={busy} act={act} />)}</ul></details>
      )}
      {view.doneToday.length > 0 && (
        <details><summary>Done today ({view.doneToday.length})</summary><ul className="vs-brief-list">{view.doneToday.map((i) => <Row key={i.id} item={i} busy={busy} act={act} />)}</ul></details>
      )}
      {variant === "page" && <details data-testid="brief-profile">
        <summary>VIPs, topics and mutes</summary>
        {profileText && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(240px, 100%), 1fr))", gap: 8, marginTop: 8 }}>
            <label className="vs-field-label">VIPs: one email per line; add <span className="mono">2</span> for tier 2
              <textarea className="vs-textarea" rows={5} value={profileText.vips} onChange={(e) => setProfileText({ ...profileText, vips: e.target.value })} placeholder="manager@example.com" />
            </label>
            <label className="vs-field-label">Topics: one per line; end with <span className="mono">!</span> for high priority
              <textarea className="vs-textarea" rows={5} value={profileText.topics} onChange={(e) => setProfileText({ ...profileText, topics: e.target.value })} placeholder={"inbound !\nsafety"} />
            </label>
            <label className="vs-field-label">Mutes: a sender, <span className="mono">@domain</span>, or a subject phrase
              <textarea className="vs-textarea" rows={5} value={profileText.mutes} onChange={(e) => setProfileText({ ...profileText, mutes: e.target.value })} placeholder={"@newsletters.example.com\nweekly digest"} />
            </label>
          </div>
        )}
        <div className="vs-brief-actions">
          <button type="button" className="vs-btn" disabled={busy || !profileText} data-testid="brief-profile-save" onClick={() => profileText && void run(api.briefSaveProfile(textToProfile(profileText)), "Saved. Your list is re-ranked.")}>
            Save and re-rank
          </button>
        </div>
      </details>}
    </section>
  );
}
