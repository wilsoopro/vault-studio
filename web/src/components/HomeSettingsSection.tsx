/**
 * web/src/components/HomeSettingsSection.tsx — Settings → Home (wave 1).
 *
 * The greeting name, the timezone, the notes vault (F2), the automations the
 * opening intro starts (#1), and "show every view intro again" (#2). Saved
 * through POST /api/config/home, which validates the timezone and refuses a
 * vault outside the workspace roots. Every field is empty by default.
 *
 * Wave 2 adds the Morning brief (mail server + read tool, the optional Slack
 * send target, the optional brief note file) and the Vault Brain project
 * folders; the server refuses a sending tool as the mail tool and any folder
 * outside the workspace roots.
 *
 * Wave 5 adds the work hours (Sessions, Calendar) and the calendar MCP
 * server + read tool; the server refuses a write tool as the calendar tool.
 *
 * Wave 6 (#21) closes the Settings gaps: a live greeting preview for the
 * name + timezone, the rest of the Morning brief block (the mail tool's
 * arguments and message cap, the Slack channel/text argument names), and
 * the CLI panel's limits and its off-by-default shell-string switch. The
 * draft is checked with the SAME shared validators the server runs
 * (lib/wave6.ts homeDraftProblem) before anything is sent.
 *
 * S2: the vault folder and the Brain folders get a "Pick" button that opens
 * the server-side folder picker, limited to inside the workspace roots
 * (Settings > Folders, ./FoldersSection.tsx, edits those roots).
 */
import { useEffect, useId, useRef, useState } from "react";
import type { AutomationJob, BriefConfig, CliPanelConfig } from "@shared/types";
import { api } from "../api/client";
import { useStore } from "../store";
import { greetingLine } from "../lib/home";
import { homeDraftProblem, homeRefusalInMoreFold, parseArgsJson } from "../lib/wave6";
import { addBrainLine, brainLines, removeBrainLine } from "../lib/folders";
import { BRAIN_PAGE_HINT } from "../lib/brain-folders";
import { FolderPicker } from "./FolderPicker";
import { useSettingsFocus } from "./useSettingsFocus";
import { useSettingsSave } from "./useSettingsSave";
import { SETTINGS_PATHS as SP } from "@shared/settings-paths";

/** IANA zones this browser knows (for the suggestion list), or none. */
function knownZones(): string[] {
  try {
    return typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  } catch {
    return [];
  }
}

/** A labelled single-line text field (wave 2 brief settings). */
function Labeled(props: { label: string; testId: string; value: string; set: (v: string) => void; placeholder: string }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="vs-field-label">{props.label}</label>
      <input id={id} className="vs-input mono" data-testid={props.testId} value={props.value} placeholder={props.placeholder} onChange={(e) => props.set(e.target.value)} />
    </div>
  );
}

/** The one help line under a Basics field (12 words at most; settings-words.test.ts checks every `data-help` line). */
function Help({ children }: { children: string }) {
  return <div data-help style={{ fontSize: 12, color: "var(--text-faint)", marginTop: 2 }}>{children}</div>;
}

const groupBox = { border: "1px solid var(--border)", borderRadius: 6, margin: "10px 0", padding: "6px 10px" } as const;
const groupNote = { margin: "0 0 6px", fontSize: 12, color: "var(--text-dim)" } as const;

export function HomeSettingsSection() {
  const config = useStore((s) => s.config);
  const restoreIntros = useStore((s) => s.restoreIntros);
  const ids = { name: useId(), tz: useId(), zones: useId(), root: useId(), daily: useId() };
  const [displayName, setDisplayName] = useState(config?.displayName ?? "");
  const [timezone, setTimezone] = useState(config?.timezone ?? "");
  const [root, setRoot] = useState(config?.vault?.root ?? "");
  const [dailyDir, setDailyDir] = useState(config?.vault?.dailyDir ?? "");
  const [autoIds, setAutoIds] = useState<string[]>(config?.intro?.runAutomations ?? []);
  // Wave 2: Morning brief + Vault Brain.
  const b = config?.brief ?? undefined;
  const [mailServer, setMailServer] = useState(b?.mail?.server ?? "");
  const [mailTool, setMailTool] = useState(b?.mail?.tool ?? "");
  const [slackServer, setSlackServer] = useState(b?.slack?.server ?? "");
  const [slackTool, setSlackTool] = useState(b?.slack?.tool ?? "");
  const [slackChannel, setSlackChannel] = useState(b?.slack?.channel ?? "");
  const [briefFile, setBriefFile] = useState(b?.file ?? "");
  const [brainRoots, setBrainRoots] = useState((config?.brain?.roots ?? []).join("\n"));
  // Wave 5: work hours and the calendar MCP.
  const [schedStart, setSchedStart] = useState(config?.schedule?.start ?? "09:00");
  const [schedEnd, setSchedEnd] = useState(config?.schedule?.end ?? "17:00");
  const [workDays, setWorkDays] = useState<number[]>(config?.schedule?.workDays ?? [1, 2, 3, 4, 5]);
  const [calServer, setCalServer] = useState(config?.calendar?.server ?? "");
  const [calTool, setCalTool] = useState(config?.calendar?.tool ?? "");
  // Some calendar tools take start_date / end_date as MM-DD-YYYY.
  const [calOutlook, setCalOutlook] = useState(config?.calendar?.dateFormat === "mm-dd-yyyy");
  // Wave 6 (#21): the rest of the brief block.
  const [mailArgs, setMailArgs] = useState(b?.mail?.args && Object.keys(b.mail.args).length ? JSON.stringify(b.mail.args) : "");
  const [mailMax, setMailMax] = useState(String(b?.mail?.maxMessages ?? 25));
  const [slackChannelArg, setSlackChannelArg] = useState(b?.slack?.channelArg ?? "channel");
  const [slackTextArg, setSlackTextArg] = useState(b?.slack?.textArg ?? "text");
  // Daily brief: the morning summary to your own Slack DM (off by default).
  const [digestDm, setDigestDm] = useState(b?.digest?.channel ?? "");
  const [digestOn, setDigestOn] = useState(b?.digest?.enabled === true);
  // Wave 6 (#20): the CLI panel.
  const cp = config?.cliPanel;
  const [cliShell, setCliShell] = useState(cp?.allowShell === true);
  const [cliTimeout, setCliTimeout] = useState(String(cp?.timeoutSec ?? 60));
  const [cliOutput, setCliOutput] = useState(String(cp?.maxOutputKb ?? 256));
  const [cliPrograms, setCliPrograms] = useState((cp?.programs ?? []).join(", "));
  // Wave 7 (#16): where digests are written, and the Slack digest's READ tool.
  const dg = config?.digests;
  const [digestFolder, setDigestFolder] = useState(dg?.folder ?? "Digests");
  const [digestSlackServer, setDigestSlackServer] = useState(dg?.slack?.server ?? "");
  const [digestSlackTool, setDigestSlackTool] = useState(dg?.slack?.tool ?? "");
  const [digestTaskDays, setDigestTaskDays] = useState(String(dg?.taskDays ?? 7));
  // The More fold (daily brief, work hours, CLI panel, digests) starts open only when one of its blocks is already set.
  const [moreOpen, setMoreOpen] = useState(() => Boolean(b || config?.calendar || dg?.slack || cp?.allowShell || (cp?.programs ?? []).length > 0));
  const [now] = useState(() => new Date());
  const [jobs, setJobs] = useState<AutomationJob[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | undefined>();
  const [zones] = useState(knownZones);
  // S2: which field the folder picker is filling (the vault folder or a Brain line).
  const [picking, setPicking] = useState<"vault" | "brain" | undefined>();
  // The Vault Brain page's "Open Settings" lands on the Brain folders, with
  // the folder picker button focused (Enter opens the picker).
  const brainRef = useRef<HTMLFieldSetElement>(null);
  const brainPickRef = useRef<HTMLButtonElement>(null);
  const settingsFocus = useStore((s) => s.settingsFocus);
  useEffect(() => {
    if (settingsFocus !== "brain") return;
    // After this commit's other effects: the Settings layer moves focus into
    // itself when it opens, and that must not win over this button.
    const t = window.setTimeout(() => brainPickRef.current?.focus({ preventScroll: true }), 0);
    return () => window.clearTimeout(t);
  }, [settingsFocus]);
  useSettingsFocus("brain", brainRef);

  useEffect(() => {
    api.listJobs().then(setJobs).catch(() => setJobs([]));
  }, []);

  // Every field this section saves, as one comparable string. "Unsaved" is
  // measured from what the fields held when the section opened or last saved.
  const fieldsKey = JSON.stringify([
    displayName, timezone, root, dailyDir, autoIds,
    mailServer, mailTool, mailArgs, mailMax, slackServer, slackTool, slackChannel, slackChannelArg, slackTextArg, briefFile, digestDm, digestOn,
    brainRoots, schedStart, schedEnd, workDays, calServer, calTool, calOutlook,
    cliShell, cliTimeout, cliOutput, cliPrograms, digestFolder, digestSlackServer, digestSlackTool, digestTaskDays,
  ]);
  const [storedKey, setStoredKey] = useState(fieldsKey);

  /** Show why the save did not happen, and hand the reason to the caller. */
  const refuse = (text: string): string => {
    setMsg({ ok: false, text });
    // A field at fault inside the More fold: open it so the field can be seen.
    if (homeRefusalInMoreFold(text)) setMoreOpen(true);
    return text;
  };
  /** Save the section. Answers undefined when saved, else the reason (also shown by the button). */
  async function save(): Promise<string | undefined> {
    try {
      // Wave 6: the mail tool's arguments are typed as JSON (an object).
      const args = parseArgsJson(mailArgs);
      // (refuse opens the More fold, where this field sits.)
      if ("error" in args) return refuse(`Daily brief: ${args.error}`);
      // Wave 2: an empty server/tool pair leaves that part of the brief unset.
      const mail = mailServer.trim() && mailTool.trim() ? { server: mailServer.trim(), tool: mailTool.trim(), args: args.value, maxMessages: Number(mailMax) } : undefined;
      const slack =
        slackServer.trim() && slackTool.trim() && slackChannel.trim()
          ? { server: slackServer.trim(), tool: slackTool.trim(), channel: slackChannel.trim(), channelArg: slackChannelArg.trim(), textArg: slackTextArg.trim() }
          : undefined;
      const digest = digestDm.trim() ? { channel: digestDm.trim(), enabled: digestOn } : undefined;
      const brief: BriefConfig | null =
        mail || slack || briefFile.trim() || digest
          ? { ...(mail ? { mail } : {}), ...(slack ? { slack } : {}), ...(briefFile.trim() ? { file: briefFile.trim() } : {}), ...(digest ? { digest } : {}) }
          : null;
      const schedule = { workDays, start: schedStart.trim() || "09:00", end: schedEnd.trim() || "17:00" };
      const cliPanel: CliPanelConfig = {
        allowShell: cliShell,
        timeoutSec: Number(cliTimeout),
        maxOutputKb: Number(cliOutput),
        programs: cliPrograms.split(/[\s,]+/).map((p) => p.trim()).filter(Boolean),
      };
      // Wave 6 (#21): the shared validators, before the request (the server runs them again).
      const problem = homeDraftProblem({ displayName: displayName.trim(), timezone, schedule, brief });
      if (problem) return refuse(problem);
      const { config: next } = await api.saveHomeSettings({
        displayName: displayName.trim() || null,
        timezone: timezone.trim() || null,
        vault: root.trim() ? { root: root.trim(), dailyDir: dailyDir.trim() } : null,
        intro: { runAutomations: autoIds },
        brief,
        brain: { roots: brainRoots.split("\n").map((r) => r.trim()).filter((r) => r !== "") },
        schedule,
        // An empty server/tool pair leaves the calendar unset; other calendar fields are kept.
        calendar:
          calServer.trim() && calTool.trim()
            ? {
                args: {},
                startArg: "start",
                endArg: "end",
                maxEvents: 200,
                ...(config?.calendar ?? {}),
                server: calServer.trim(),
                tool: calTool.trim(),
                // A calendar tool with start_date / end_date as MM-DD-YYYY, and a week view.
                ...(calOutlook
                  ? { dateFormat: "mm-dd-yyyy" as const, startArg: "start_date", endArg: "end_date", args: { ...(config?.calendar?.args ?? {}), view: "week" } }
                  : { dateFormat: "iso" as const, ...(config?.calendar?.dateFormat === "mm-dd-yyyy" ? { startArg: "start", endArg: "end" } : {}) }),
              }
            : null,
        cliPanel,
        // Wave 7: an empty server/tool pair leaves the Slack digest unset.
        digests: {
          folder: digestFolder.trim() || "Digests",
          taskDays: Number(digestTaskDays),
          ...(digestSlackServer.trim() && digestSlackTool.trim()
            ? { slack: { args: {}, maxMessages: 50, ...(dg?.slack ?? {}), server: digestSlackServer.trim(), tool: digestSlackTool.trim() } }
            : {}),
        },
      });
      useStore.setState({ config: next });
      setMsg({ ok: true, text: "✓ Saved." });
      // The fields now match what is stored.
      setStoredKey(fieldsKey);
      return undefined;
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
  }

  // Inside Settings the sticky Save sends this section too (and the leave
  // guard sees its edits); anywhere else it keeps its own Save button.
  const hosted = useSettingsSave("home", fieldsKey !== storedKey, async () => {
    const problem = await save();
    if (problem) throw new Error(`Home and notes: ${problem}`);
  });

  return (
    <section data-testid="home-settings" style={{ marginBottom: 16 }}>
      <h3 style={{ fontSize: 15, marginBottom: 4 }}>Home and notes</h3>
      <p style={{ margin: "0 0 8px", fontSize: 13, color: "var(--text-dim)" }}>Set what the Home page says and where your notes are kept.</p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(240px, 100%), 1fr))", gap: 8 }}>
        <div>
          <label htmlFor={ids.name} className="vs-field-label">What should Studio call you?</label>
          <input id={ids.name} className="vs-input" data-testid="home-display-name" value={displayName} placeholder="e.g. Sam" onChange={(e) => setDisplayName(e.target.value)} />
          <Help>Shown in the greeting on the Home page.</Help>
        </div>
        <div>
          <label htmlFor={ids.tz} className="vs-field-label">Your time zone</label>
          <input id={ids.tz} className="vs-input mono" data-testid="home-timezone" list={ids.zones} value={timezone} placeholder="e.g. Asia/Singapore (blank: this device's)" onChange={(e) => setTimezone(e.target.value)} />
          <datalist id={ids.zones}>
            {zones.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
          <Help>Type a city near you, then pick from the list.</Help>
        </div>
        <div>
          <label htmlFor={ids.root} className="vs-field-label">Where are your notes kept?</label>
          <div className="vs-pick-row">
            <input id={ids.root} className="vs-input mono" data-testid="home-vault-root" value={root} placeholder="Press Choose a folder" onChange={(e) => setRoot(e.target.value)} />
            {/* S2: pick it with the folder picker, inside the workspace roots (Settings > Folders). */}
            <button type="button" className="vs-btn-ghost vs-btn" data-testid="home-vault-pick" onClick={() => setPicking("vault")}>Choose a folder</button>
          </div>
          <Help>The folder that holds your notes. Blank is fine.</Help>
        </div>
        <div>
          <label htmlFor={ids.daily} className="vs-field-label">Folder for your daily notes</label>
          <input id={ids.daily} className="vs-input mono" data-testid="home-vault-daily" value={dailyDir} placeholder="e.g. Daily" onChange={(e) => setDailyDir(e.target.value)} />
          <Help>A folder name inside your notes folder. Blank uses it directly.</Help>
        </div>
      </div>
      {/* Wave 6 (#21): what Home will say, with this name and zone (an invalid zone falls back to the browser's). */}
      <p className="vs-home-dim" data-testid="home-greeting-preview" style={{ margin: "6px 0 0" }}>
        Home will say: <strong>{greetingLine(now, timezone.trim() || undefined, displayName.trim() || undefined)}</strong>
      </p>
      <fieldset style={groupBox}>
        <legend className="vs-field-label">Automations to start when Studio opens</legend>
        {/* Started by the opening intro, once per browser tab; the server allows one start every 10 minutes (server/intro-automations.ts). */}
        <p data-help style={groupNote}>Ticked ones start when Studio opens, at most every 10 minutes.</p>
        {jobs.length === 0 ? (
          <span style={{ fontSize: 12, color: "var(--text-dim)" }}>No automations yet. Add one on the Automations page.</span>
        ) : (
          jobs.map((j) => (
            <label key={j.id} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
              <input
                type="checkbox"
                data-testid={`home-intro-job-${j.id}`}
                checked={autoIds.includes(j.id)}
                onChange={(e) => setAutoIds(e.target.checked ? [...autoIds, j.id] : autoIds.filter((x) => x !== j.id))}
              />
              {j.name}
            </label>
          ))
        )}
      </fieldset>
      {/* Wave 2 (#5): folders whose sub-folders are projects; each must sit inside a workspace root. */}
      <fieldset ref={brainRef} data-testid="brain-settings" style={groupBox}>
        <legend className="vs-field-label">Project folders for Vault Brain</legend>
        <p data-help style={groupNote}>Each folder inside these shows as a project.</p>
        {/* One row per folder (the stored value is unchanged: the same list of folders). */}
        {brainLines(brainRoots).length === 0 ? (
          <p data-testid="brain-roots-empty" style={{ margin: "0 0 4px", fontSize: 12, color: "var(--text-dim)" }}>None yet. Press Choose a folder to add.</p>
        ) : (
          <ul className="vs-folder-roots" data-testid="brain-roots">
            {brainLines(brainRoots).map((p) => (
              <li key={p} data-testid="brain-root">
                <span className="mono">{p}</span>
                <button type="button" className="vs-btn-ghost vs-btn" aria-label={`Remove this folder: ${p}`} onClick={() => setBrainRoots((cur) => removeBrainLine(cur, p))}>Remove this folder</button>
              </li>
            ))}
          </ul>
        )}
        {/* S2: add a row with the folder picker (inside the workspace roots). */}
        <button ref={brainPickRef} type="button" className="vs-btn-ghost vs-btn" data-testid="brain-roots-pick" style={{ marginTop: 4 }} onClick={() => setPicking("brain")}>Choose a folder to add</button>
        {/* This field refuses a folder outside the allowed folders, so the drive hint points to the page that allows it. */}
        <p data-testid="brain-roots-drive-hint" style={{ margin: "4px 0 0", fontSize: 12, color: "var(--text-dim)" }}>{BRAIN_PAGE_HINT}</p>
      </fieldset>
      {/* The blocks below name connected apps by their IDs and tool names: folded away, open when one is already set. */}
      {/* The state follows a toggle by hand (onToggle), so a refusal can reopen a fold the user closed. */}
      <details data-testid="home-more" open={moreOpen} onToggle={(e) => setMoreOpen(e.currentTarget.open)} style={{ margin: "10px 0" }}>
        <summary data-testid="home-more-toggle" style={{ fontSize: 13, cursor: "pointer", color: "var(--text-dim)" }}>More: daily brief, work hours, command panel, digests</summary>
        <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--text-dim)" }}>
          These blocks read your mail, calendar and Slack through apps you connected (MCP servers). An app ID is the short name shown under{" "}
          {SP.apps} &gt; Your apps &gt; Details. A tool name is one of the actions that app lists there after a test.
        </p>
      {/* Wave 2 (#3): the Morning brief reads mail through an ENABLED MCP server (Settings > Tools & connections > Apps). */}
      <fieldset style={groupBox} data-testid="home-brief-settings">
        <legend className="vs-field-label">Daily brief</legend>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(200px, 100%), 1fr))", gap: 8 }}>
          <Labeled label="Mail app ID" testId="brief-mail-server" value={mailServer} set={setMailServer} placeholder="e.g. ms365-outlook" />
          <Labeled label="Its tool that lists mail (read-only)" testId="brief-mail-tool" value={mailTool} set={setMailTool} placeholder="e.g. list-mail-messages" />
          <Labeled label="Slack app ID (optional)" testId="brief-slack-server" value={slackServer} set={setSlackServer} placeholder="e.g. slack (blank: nothing is sent)" />
          <Labeled label="Its tool that sends a message" testId="brief-slack-tool" value={slackTool} set={setSlackTool} placeholder="e.g. send_message" />
          <Labeled label="Slack channel ID for drafts" testId="brief-slack-channel" value={slackChannel} set={setSlackChannel} placeholder="e.g. C0123456789 (a channel or DM ID)" />
          <Labeled label="Brief note file (optional; {date} becomes the date)" testId="brief-file" value={briefFile} set={setBriefFile} placeholder="Daily/{date}/brief.md" />
          <Labeled label="Extra settings for the mail tool (JSON: text in curly brackets)" testId="brief-mail-args" value={mailArgs} set={setMailArgs} placeholder='e.g. {"folder":"Inbox"}' />
          <Labeled label="Most emails to sort (1-100)" testId="brief-mail-max" value={mailMax} set={setMailMax} placeholder="25" />
          <Labeled label="Send tool's field name for the channel" testId="brief-slack-channel-arg" value={slackChannelArg} set={setSlackChannelArg} placeholder="e.g. channel" />
          <Labeled label="Send tool's field name for the message" testId="brief-slack-text-arg" value={slackTextArg} set={setSlackTextArg} placeholder="e.g. text" />
          <Labeled label="Your Slack self-DM ID (for the morning summary)" testId="brief-digest-dm" value={digestDm} set={setDigestDm} placeholder="e.g. D0123ABCDEF" />
        </div>
        <label style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 6, fontSize: 13 }}>
          <input type="checkbox" data-testid="brief-digest-on" checked={digestOn} onChange={(e) => setDigestOn(e.target.checked)} />
          Post the morning summary to my own Slack DM after each day's first brief, through the Slack send tool above. This post does not ask first; it only ever goes to that DM.
        </label>
        <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--text-dim)" }}>
          Mail is only read. A draft is sent only after you approve its own card, at every safety level, No limits included.
        </p>
      </fieldset>
      {/* Wave 5 (#12, #13): work hours (Sessions inside/outside, Calendar free gaps) and the calendar MCP (read-only). */}
      <fieldset style={groupBox} data-testid="home-calendar-settings">
        <legend className="vs-field-label">Work hours and calendar</legend>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(200px, 100%), 1fr))", gap: 8 }}>
          <Labeled label="Work starts (HH:MM)" testId="schedule-start" value={schedStart} set={setSchedStart} placeholder="09:00" />
          <Labeled label="Work ends (HH:MM)" testId="schedule-end" value={schedEnd} set={setSchedEnd} placeholder="17:00" />
          <Labeled label="Calendar app ID" testId="calendar-server" value={calServer} set={setCalServer} placeholder="e.g. ms365-outlook" />
          <Labeled label="Its tool that lists events (read-only)" testId="calendar-tool" value={calTool} set={setCalTool} placeholder="e.g. list_events" />
        </div>
        <label style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 6, fontSize: 13 }}>
          <input type="checkbox" data-testid="calendar-outlook" checked={calOutlook} onChange={(e) => setCalOutlook(e.target.checked)} />
          Calendar tool takes start_date / end_date as MM-DD-YYYY (<span className="mono">calendar_view</span>-style, week view)
        </label>
        <div role="group" aria-label="Work days" style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 6, fontSize: 13 }}>
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d, i) => (
            <label key={d} style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
              <input type="checkbox" data-testid={`schedule-day-${i + 1}`} checked={workDays.includes(i + 1)} onChange={(e) => setWorkDays(e.target.checked ? [...workDays, i + 1].sort() : workDays.filter((x) => x !== i + 1))} />
              {d}
            </label>
          ))}
        </div>
        <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--text-dim)" }}>
          The calendar is only read, with a tool the server marks read-only or a list_/get_ tool; a create, update or delete tool is refused.
        </p>
      </fieldset>
      {/* Wave 6 (#20): the CLI panel's limits. Shell strings are OFF by default; when on, each one still needs its own approval card. */}
      <fieldset style={groupBox} data-testid="home-cli-settings">
        <legend className="vs-field-label">Command panel</legend>
        <p style={groupNote}>The command panel (the CLI page) is a Studio page that runs programs on this computer by name. These are its limits.</p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(200px, 100%), 1fr))", gap: 8 }}>
          <Labeled label="Time limit per run (seconds, 1-600)" testId="cli-timeout" value={cliTimeout} set={setCliTimeout} placeholder="60" />
          <Labeled label="Output limit (KB, 16-1024)" testId="cli-output-kb" value={cliOutput} set={setCliOutput} placeholder="256" />
          <Labeled label="Only these programs (optional)" testId="cli-programs" value={cliPrograms} set={setCliPrograms} placeholder="e.g. git, npm, ls (blank: any program)" />
        </div>
        <label style={{ display: "flex", gap: 6, alignItems: "flex-start", fontSize: 13, marginTop: 6 }}>
          <input type="checkbox" data-testid="cli-allow-shell" checked={cliShell} onChange={(e) => setCliShell(e.target.checked)} />
          <span>
            Allow shell strings (a whole command typed as one line). Each one is shown to you and runs only after you approve that exact text, once; no safety level, No limits included, skips
            it. Not available while a program list is set.
          </span>
        </label>
      </fieldset>
      {/* Wave 7 (#16): digests write one file each into the vault; the Slack digest reads (never posts) through an ENABLED MCP read tool. */}
      <fieldset style={groupBox} data-testid="home-digest-settings">
        <legend className="vs-field-label">Digests</legend>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(200px, 100%), 1fr))", gap: 8 }}>
          <Labeled label="Folder for digests, inside your notes folder" testId="digest-folder" value={digestFolder} set={setDigestFolder} placeholder="Digests" />
          <Labeled label="Days of tasks to review (1-60)" testId="digest-task-days" value={digestTaskDays} set={setDigestTaskDays} placeholder="7" />
          <Labeled label="Slack app ID (optional)" testId="digest-slack-server" value={digestSlackServer} set={setDigestSlackServer} placeholder="e.g. slack (blank: no Slack digest)" />
          <Labeled label="Its tool that reads messages" testId="digest-slack-tool" value={digestSlackTool} set={setDigestSlackTool} placeholder="e.g. list_messages" />
        </div>
        <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--text-dim)" }}>
          A digest never sends or posts anything. Email drafts read mail through the Daily brief's mail tool; the Slack tool must be a read tool (a send or post tool is refused).
        </p>
      </fieldset>
        <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--text-dim)" }}>
          Vault Brain can take project names, tracks and tags from your own file, <span className="mono">$VAULT_STUDIO_HOME/brain/inventory.json</span> (optional).
        </p>
        <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--text-dim)" }}>
          A built-in vault-opening video plays by default. To use your own, put <span className="mono">vault-open.webm</span> or <span className="mono">vault-open.mp4</span> in{" "}
          <span className="mono">$VAULT_STUDIO_HOME/intro/</span>. Yours replaces the built-in one.
        </p>
      </details>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        {/* Inside Settings the one sticky Save sends this section. */}
        {!hosted && <button type="button" className="vs-btn" data-testid="home-settings-save" onClick={() => void save()}>Save Home and notes</button>}
        <button
          type="button"
          className="vs-btn-ghost vs-btn"
          data-testid="home-restore-intros"
          onClick={() => {
            restoreIntros();
            setMsg({ ok: true, text: "✓ Done. Each page shows its welcome note once more." });
          }}
        >
          Show each page&apos;s welcome note again
        </button>
        <a className="vs-link" href="/?intro=force" data-testid="home-replay-intro">Play the opening video again</a>
        {msg && (
          <span role={msg.ok ? "status" : "alert"} data-testid="home-settings-msg" style={{ fontSize: 12, color: msg.ok ? "var(--text-dim)" : "var(--danger)" }}>
            {msg.text}
          </span>
        )}
      </div>
      {picking === "vault" && (
        <FolderPicker title="Choose the folder that holds your notes" scope="roots" start={root.trim() || undefined} rule={{ insideRoot: true }} onPick={setRoot} onClose={() => setPicking(undefined)} />
      )}
      {picking === "brain" && (
        <FolderPicker
          title="Choose a project folder for Vault Brain"
          scope="roots"
          start={root.trim() || undefined}
          rule={{ insideRoot: true }}
          onPick={(p) => setBrainRoots((cur) => addBrainLine(cur, p))}
          onClose={() => setPicking(undefined)}
        />
      )}
    </section>
  );
}
