/**
 * web/src/pages/Home.tsx — the Home view: where a new tab lands (wave 1, #2).
 *
 * A hero with the greeting ("Good morning, <displayName>.", in the configured
 * timezone) and four ring stats built from APIs that already exist — chat
 * sessions today, builds waiting for review, the next automation, active
 * lessons — each opening the view or overlay it summarises. Below it,
 * today's daily note from the vault (F2: agenda timeline, tasks, the note)
 * and the plugin panels (F1). Wave 2 adds today's inbox (#4: note bullets +
 * the Morning brief, with filter chips and dismiss/undo) and a Morning brief
 * card (#3). Wave 9 adds an Apps row above the columns: one small card per
 * plugin listed as an App, with its summary's state word and headline. All of
 * that is the "Show all tools" Home. Simple view draws only the hero, the Setup
 * bar and the recent chats (lib/home.ts homeParts), and does not ask for the
 * builds, automations, lessons or daily note. Every number reads live data; nothing personal
 * is built in, and an unset displayName/vault simply leaves those parts out.
 */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import type { AutomationJob, Build, BuildStatus, Lesson } from "@shared/types";
import { api, type DailyNote, type PluginInfo } from "../api/client";
import { useStore } from "../store";
import { SectionIntro } from "../components/SectionIntro";
import { QuickLaunchDock } from "../components/QuickLaunchDock";
import { HomePickUp } from "../components/HomePickUp";
import { agendaFromSections, clockIn, countTasks, dailyCounts, friendlyDate, greetingLine, homeNextStep, homeParts, nextAutomation, sameDayCount, safeZone, todayIn, type HomePart } from "../lib/home";
import { renderMarkdown } from "../lib/markdown";
import { BriefCard, InboxCard, useBriefView } from "../components/HomeInbox";
import { QuickNote } from "../components/QuickNote";
import { ArrowRight, PlugsConnected } from "@phosphor-icons/react";
import { HomeAppCard, useApps } from "../components/Apps";
import { GetStarted } from "../components/GetStarted";
import { SetupProgressBarView } from "../components/SettingsChrome";
import { useSetupFacts } from "../components/useSetupFacts";
import { setupProgress } from "../lib/settings-layout";
import { useShowAllTools } from "../lib/rail-mode";

const SPARK_DAYS = 14;
/** Builds that are finished one way or another (not "open"). */
const DONE_BUILD: ReadonlySet<BuildStatus> = new Set(["accepted", "rejected", "failed", "cancelled"]);

/** Show the recorded number directly. Loading and failures are never displayed as zero. */
function RingStat(props: { testId: string; label: string; value: ReactNode; sub?: string; ring: { value: number; max: number }; spark?: number[]; onOpen: () => void; openLabel: string }) {
  return <button type="button" className="vs-ring-stat" data-testid={props.testId} onClick={props.onOpen} aria-label={`${props.label}: ${typeof props.value === "string" || typeof props.value === "number" ? props.value : ""}. ${props.openLabel}`}>
    <span className="vs-ring-stat-label">{props.label}</span>
    <span className="vs-ring-stat-value">{props.value}</span>
    {props.sub && <span className="vs-ring-stat-sub">{props.sub}</span>}
  </button>;
}

function SectionHead({ n, title, aside }: { n: string; title: string; aside?: ReactNode }) {
  return (
    <div className="vs-home-head">
      <span className="vs-eyebrow">{n}</span>
      <h3>{title}</h3>
      <span className="vs-home-rule" aria-hidden="true" />
      {aside && <span className="vs-eyebrow">{aside}</span>}
    </div>
  );
}

/** Re-render every 30 s so the greeting and clock follow the day. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(t);
  }, []);
  return now;
}

function NoteCard({ note, onSettings }: { note: DailyNote | undefined; onSettings: () => void }) {
  const html = useMemo(() => (note?.kind === "note" ? renderMarkdown(note.markdown) : ""), [note]);
  const agenda = note?.kind === "note" ? agendaFromSections(note.sections) : [];
  const tasks = note?.kind === "note" ? countTasks(note.markdown) : { open: 0, done: 0 };
  if (!note) return <div className="vs-card vs-home-card vs-home-empty">Loading today's note…</div>;
  if (note.kind === "no-vault") {
    return (
      <div className="vs-card vs-home-card vs-home-empty" data-testid="home-note-empty">
        <strong>No vault connected.</strong>
        <p>Point Vault Studio at a notes folder inside one of your workspace roots and today's daily note shows here.</p>
        <button type="button" className="vs-btn" onClick={onSettings} data-testid="home-open-settings">Set a vault in Settings</button>
      </div>
    );
  }
  if (note.kind === "no-note") {
    return (
      <div className="vs-card vs-home-card vs-home-empty" data-testid="home-note-empty">
        <strong>Today's note is empty.</strong>
        <p>
          No daily note for <span className="mono">{note.date}</span> yet. Create <span className="mono">{note.date}.md</span> in your vault's daily folder.
        </p>
      </div>
    );
  }
  return (
    <div className="vs-card vs-home-card" data-testid="home-note">
      {agenda.length > 0 && (
        <ol className="vs-agenda" aria-label="Today's agenda" data-testid="home-agenda">
          {agenda.map((a, i) => (
            <li key={`${a.time}-${i}`}>
              <time className="mono">{a.time}</time>
              <span>{a.title}</span>
            </li>
          ))}
        </ol>
      )}
      {tasks.open + tasks.done > 0 && (
        <p className="vs-home-tasks" data-testid="home-tasks">
          {tasks.open} open task{tasks.open === 1 ? "" : "s"} · {tasks.done} done
        </p>
      )}
      <details className="vs-home-note">
        <summary>
          Full note <span className="mono">{note.file}</span>
        </summary>
        {/* renderMarkdown escapes raw HTML and unsafe link schemes (lib/markdown.ts). */}
        <div className="vs-markdown" dangerouslySetInnerHTML={{ __html: html }} />
      </details>
    </div>
  );
}

export function Home() {
  const config = useStore((s) => s.config);
  const showAll = useShowAllTools();
  const sessions = useStore((s) => s.sessions);
  const setView = useStore((s) => s.setView);
  const openPanel = useStore((s) => s.openPanel);
  const openApp = useStore((s) => s.openApp);
  const apps = useApps();
  const setAutomations = useStore((s) => s.setAutomations);
  const setLessons = useStore((s) => s.setLessons);
  const setSettings = useStore((s) => s.setSettings);
  const openSetup = useStore((s) => s.openSetup);
  const setupFacts = useSetupFacts();
  const now = useNow();
  const tz = safeZone(config?.timezone);
  const today = todayIn(now, tz);

  const [sourceState, setSourceState] = useState<Record<string, "loading" | "loaded" | "error">>({ builds: "loading", jobs: "loading", lessons: "loading" });
  const [pluginsError, setPluginsError] = useState(false);
  const [builds, setBuilds] = useState<Build[]>([]);
  const [jobs, setJobs] = useState<AutomationJob[]>([]);
  const [lessons, setLessonsList] = useState<Lesson[]>([]);
  /** undefined until loaded, so the "Set up" line never flashes a false "none". */
  const [plugins, setPlugins] = useState<PluginInfo[] | undefined>();
  const brief = useBriefView();
  const [note, setNote] = useState<DailyNote | undefined>();
  const [noteErr, setNoteErr] = useState<string | undefined>();
  /** Wave 7: bumped after a quick capture so the note card re-reads. */
  const [noteRev, setNoteRev] = useState(0);

  useEffect(() => {
    // Simple view shows none of these, so it does not ask for them.
    if (!showAll) return;
    let live = true;
    const state = (key: string, value: "loaded" | "error") => { if (live) setSourceState((s) => ({ ...s, [key]: value })); };
    api.listBuilds().then((v) => { if (live) setBuilds(v); state("builds", "loaded"); }).catch(() => state("builds", "error"));
    api.listJobs().then((v) => { if (live) setJobs(v); state("jobs", "loaded"); }).catch(() => state("jobs", "error"));
    api.listLessons().then((v) => { if (live) setLessonsList(v); state("lessons", "loaded"); }).catch(() => state("lessons", "error"));
    api.getPlugins().then((r) => { if (live) setPlugins(r.plugins.filter((p) => p.hasPanel)); }).catch(() => { if (live) setPluginsError(true); });
    return () => { live = false; };
  }, [showAll]);

  useEffect(() => {
    if (!showAll) return;
    let live = true;
    setNoteErr(undefined);
    api
      .getDailyNote(today)
      .then((n) => live && setNote(n))
      .catch((e: unknown) => live && setNoteErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
    // Re-read when the configured vault changes, the day rolls over, or a
    // quick note was just captured (wave 7).
  }, [showAll, today, config?.vault?.root, config?.vault?.dailyDir, noteRev]);

  const sessionTimes = sessions.map((s) => s.updatedAt);
  const sessionsToday = sameDayCount(sessionTimes, now, tz);
  const ready = builds.filter((b) => b.status === "ready").length;
  const openBuilds = builds.filter((b) => !DONE_BUILD.has(b.status)).length;
  const next = nextAutomation(jobs, now);
  const nextLabel = next ? new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(next.at) : "—";
  const enabledJobs = jobs.filter((j) => j.enabled).length;
  const activeLessons = lessons.filter((l) => l.status === "active").length;
  const agenda = note?.kind === "note" ? agendaFromSections(note.sections) : [];
  const nowHm = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  const upNext = agenda.find((a) => a.time >= nowHm);
  // Package F (§7 fix 1): an empty source is not a card. No vault, no brief
  // yet and no plugin panels each become one link on a single quiet
  // "Set up" line, and their sections are left out.
  const showNote = Boolean(noteErr) || note?.kind !== "no-vault";
  const showBrief = brief?.kind === "run" || brief?.kind === "file";
  const showPanels = (plugins?.length ?? 0) > 0;
  const setup: { id: string; label: string; testId: string; onClick: () => void }[] = [
    ...(note?.kind === "no-vault" ? [{ id: "vault", label: "Connect a vault for today's note", testId: "home-open-settings", onClick: () => setSettings(true) }] : []),
    ...(brief?.kind === "none" ? [{ id: "brief", label: "Run your first Daily brief", testId: "home-setup-brief", onClick: () => setView("brief") }] : []),
    ...(plugins?.length === 0 ? [{ id: "panels", label: "Add a plugin panel", testId: "home-setup-panels", onClick: () => setView("panels") }] : []),
  ];
  // Wave 7 review (NIT): the section numbers follow the page's DOM order
  // (left column top to bottom, then the right; the same as the phone's
  // single column), and stay consecutive when a section is hidden. Wave 9:
  // the Apps cards, when there are any, come first.
  const sectionOrder = [
    ...(apps && apps.length > 0 ? ["apps"] : []),
    ...(showNote ? ["note"] : []),
    ...(config?.vault ? ["quick"] : []),
    "inbox",
    ...(showBrief ? ["brief"] : []),
    ...(showPanels ? ["panels"] : []),
  ];
  const sectionNo = (id: string): string => String(sectionOrder.indexOf(id) + 1).padStart(2, "0");
  const rightColumn = showBrief || showPanels;

  const recorded = (key: string, value: ReactNode) => sourceState[key] === "loaded" ? value : sourceState[key] === "error" ? "Unavailable" : "Loading…";
  const provider = config?.providers[config.defaultProvider];
  const needsConnection = !provider || provider.type === "mock";
  const progress = setupProgress(setupFacts.facts);
  // Until the setup state is read, "no real AI yet" stands in for "setup not finished", so the button does not flip.
  const nextStep = homeNextStep(setupFacts.loaded ? progress.finished : !needsConnection);
  // The provider card is for "Show all tools" with a real AI; everyone else gets one plain line.
  const providerCard = showAll && !needsConnection;
  const parts: ReadonlySet<HomePart> = new Set(homeParts(showAll));
  return (
    <section aria-label="Home" data-testid="home-view" className="vs-scroll vs-home">
      {parts.has("strip") && (
        <div className="vs-home-strip mono" data-testid="home-strip">
          WORKBENCH <span aria-hidden="true">·</span> {friendlyDate(now, tz).toUpperCase()} <span aria-hidden="true">·</span> {clockIn(now, tz)}
          <span className="vs-topbar-spacer" />
          <span>{config?.vault ? "VAULT CONFIGURED" : "NO VAULT"}</span>
        </div>
      )}

      {/* vs-anim: data-drift pauses the hero's slow gradient drift while the tab is hidden. */}
      <section className={providerCard ? "vs-hero vs-workbench-hero" : "vs-hero vs-workbench-hero vs-workbench-hero-plain"} aria-labelledby="home-greeting">
        <div className="vs-hero-body">
          {showAll && <p className="vs-eyebrow">YOUR WORKSPACE, IN FOCUS</p>}
          <h1 id="home-greeting" data-testid="home-greeting">
            {greetingLine(now, tz, config?.displayName)}
          </h1>
          {showAll ? (
            <p className="vs-hero-sub">
              It is <strong>{friendlyDate(now, tz)}</strong>.{" "}
              {upNext ? (
                <>
                  Next up at <span className="mono">{upNext.time}</span>: {upNext.title}.
                </>
              ) : config?.vault ? (
                <>{note ? "No upcoming agenda items in the loaded note." : "Your daily note has not loaded yet."}</>
              ) : (
                <>{nextStep.line}</>
              )}
            </p>
          ) : (
            // Simple view: one line that says what to do next.
            <p className="vs-hero-sub" data-testid="home-next-line">{nextStep.line}</p>
          )}
          <div className="vs-home-actions">
            <button type="button" className="vs-btn" data-testid="home-primary" onClick={() => (nextStep.action === "setup" ? openSetup() : setView("chat"))}>{nextStep.label}<ArrowRight size={18} aria-hidden="true" /></button>
            <button type="button" className="vs-btn vs-btn-ghost" data-testid="home-open-projects" onClick={() => setView("builds")}>Open Projects</button>
          </div>
          {needsConnection && (
            <p className="vs-home-ai-line" data-testid="home-ai-line">
              Chat has no real AI yet.{" "}
              <button type="button" className="vs-link" data-testid="home-setup-ai" onClick={openSetup}>Set up your AI</button>
            </p>
          )}
        </div>
        {providerCard && (
          <aside className="vs-home-connection">
            <PlugsConnected size={22} aria-hidden="true" /><strong>Your default AI service</strong>
            <p>{`${config?.defaultProvider}: configured, not a live access check. Verify login and permissions before sending sensitive context.`}</p>
            <button type="button" className="vs-link" onClick={() => setView("connections")}>Manage connections <ArrowRight size={15} aria-hidden="true" /></button>
          </aside>
        )}
      </section>
      {/* Setup X of 5, until the five setup steps are done; opens the setup wizard. Nothing shows before the first read ends. */}
      {parts.has("setupBar") && setupFacts.loaded && <SetupProgressBarView progress={progress} onOpen={openSetup} />}
      {/* Simple view ends with the recent chats: every link on it opens a page in the six-entry menu. */}
      {parts.has("pickUp") && <HomePickUp now={now} tz={tz} />}
      {/* Simple view shows one checklist (the Setup bar); Get started and the workflow strip are for "Show all tools". */}
      {parts.has("getStarted") && sourceState["builds"] === "loaded" && <GetStarted buildsCount={builds.length} />}
      {parts.has("flow") && (
        <nav className="vs-home-flow" aria-label="Workspace workflow">
          {([{ id: "connections", n: "01", label: "Connect", detail: "Accounts & context" }, { id: "chat", n: "02", label: "Work", detail: "Choose an agent" }, { id: "builds", n: "03", label: "Review", detail: "Changes & evidence" }, { id: "memory", n: "04", label: "Remember", detail: "Keep what matters" }] as const).map((step) => <button type="button" key={step.id} onClick={() => setView(step.id)}><span>{step.n}</span><strong>{step.label}</strong><small>{step.detail}</small><ArrowRight size={16} aria-hidden="true" /></button>)}
        </nav>
      )}
      {parts.has("today") && pluginsError && <p role="alert">Panels could not be loaded. Open Panels to retry; this is not an empty result.</p>}

      {/* Package F (§7 fix 1): the at-a-glance stats sit under the hero band,
          not boxed inside it. */}
      {parts.has("stats") && <div className="vs-hero-stats" role="group" aria-label="At a glance">
        <RingStat
          testId="home-stat-sessions"
          label="Sessions today"
          value={sessionsToday}
          ring={{ value: sessionsToday, max: Math.max(sessionsToday, sessions.length) }}
          spark={dailyCounts(sessionTimes, now, tz, SPARK_DAYS)}
          onOpen={() => setView("chat")}
          openLabel="Open Chat"
        />
        <RingStat
          testId="home-stat-builds"
          label="Builds to review"
          value={recorded("builds", ready)}
          sub={sourceState.builds === "loaded" && openBuilds > 0 ? `${openBuilds} open` : undefined}
          ring={{ value: ready, max: openBuilds }}
          spark={dailyCounts(builds.map((b) => Date.parse(b.createdAt)), now, tz, SPARK_DAYS)}
          onOpen={() => setView("command-centre")}
          openLabel="Open the Command Centre"
        />
        <RingStat
          testId="home-stat-automation"
          label="Next automation"
          value={recorded("jobs", nextLabel)}
          sub={sourceState.jobs === "loaded" ? (next ? next.name : enabledJobs === 0 ? "none enabled" : undefined) : undefined}
          ring={{ value: enabledJobs, max: jobs.length }}
          onOpen={() => setAutomations(true)}
          openLabel="Open Automations"
        />
        <RingStat
          testId="home-stat-lessons"
          label="Active lessons"
          value={recorded("lessons", activeLessons)}
          sub={sourceState.lessons === "loaded" && lessons.length > activeLessons ? `of ${lessons.length}` : undefined}
          ring={{ value: activeLessons, max: lessons.length }}
          onOpen={() => setLessons(true)}
          openLabel="Open Lessons"
        />
      </div>}

      {parts.has("intro") && <SectionIntro view="home" />}

      {parts.has("setupLinks") && setup.length > 0 && (
        <p className="vs-home-setup" data-testid="home-setup">
          <span className="vs-eyebrow">Set up</span>
          {setup.map((s, i) => (
            <Fragment key={s.id}>
              {i > 0 && <span aria-hidden="true">·</span>}
              <button type="button" className="vs-link vs-home-setup-link" data-testid={s.testId} onClick={s.onClick}>
                {s.label}
              </button>
            </Fragment>
          ))}
        </p>
      )}

      {/* Wave 9: one small card per App (a plugin with nav.section "Apps"):
          its state word and headline from summary(); a click opens it. */}
      {parts.has("apps") && apps && apps.length > 0 && (
        <section aria-label="Apps" data-testid="home-apps">
          <SectionHead n={sectionNo("apps")} title="Apps" aside={`${apps.length}`} />
          <div className="vs-app-cards">
            {apps.map((a) => (
              <HomeAppCard key={a.id} app={a} onOpen={() => openApp(a.id)} />
            ))}
          </div>
        </section>
      )}

      {parts.has("today") && <div className={rightColumn ? "vs-home-grid" : "vs-home-grid vs-home-grid-single"}>
        <div className="vs-home-col">
          {showNote && (
            <section aria-label="Today's note">
              <SectionHead n={sectionNo("note")} title="Today's note" aside={today} />
              {noteErr ? (
                <div role="alert" className="vs-card vs-home-card vs-home-err">
                  Could not read today's note: {noteErr}
                </div>
              ) : (
                <NoteCard note={note} onSettings={() => setSettings(true)} />
              )}
            </section>
          )}
          {/* Wave 7 (#26): one line under ## Quick Capture, and the daily split. */}
          {config?.vault && (
            <section aria-label="Quick capture">
              <SectionHead n={sectionNo("quick")} title="Quick capture" aside={today} />
              <QuickNote date={today} onSaved={() => setNoteRev((n) => n + 1)} />
            </section>
          )}
          {/* Wave 2 (#4): today's follow-ups from the note + the Morning brief. */}
          <section aria-label="Today's inbox">
            <SectionHead n={sectionNo("inbox")} title="Today's inbox" aside={today} />
            <InboxCard date={today} />
          </section>
        </div>
        {rightColumn && (
          <div className="vs-home-col">
            {/* Wave 2 (#3): the newest Morning brief at a glance. */}
            {showBrief && (
              <section aria-label="Daily brief">
                <SectionHead n={sectionNo("brief")} title="Daily brief" />
                <BriefCard view={brief} />
              </section>
            )}
            {showPanels && (
              <section aria-label="Panels">
                <SectionHead n={sectionNo("panels")} title="Panels" aside={`${plugins?.length ?? 0}`} />
                <div className="vs-card vs-home-card">
                  <ul className="vs-home-panels">
                    {plugins?.map((p) => (
                      <li key={p.id}>
                        <button type="button" className="vs-link" data-testid={`home-panel-${p.id}`} onClick={() => openPanel(p.id)}>
                          {p.title}
                        </button>
                        <span className="vs-chip">{p.source === "home" ? "data home" : "built in"}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </section>
            )}
          </div>
        )}
      </div>}
      {/* Edition 3 (package C): the quick-launch dock, sticky at the foot of Home. */}
      {parts.has("dock") && <QuickLaunchDock />}
    </section>
  );
}
