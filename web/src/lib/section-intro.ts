/**
 * web/src/lib/section-intro.ts — the one-line "what this is / when to use it"
 * intro each view carries (wave 1, #2), and which ones the user dismissed.
 *
 * The copy is generic (no product slogans, no deployment names). Dismissals
 * are per browser (localStorage) and can be restored from Settings → Home.
 */
import type { AppView } from "./views";

export const SECTION_INTROS: Record<AppView, string> = {
  connections: "Set up your agent logins, choose AWS access, and attach folders, MCP tools and reviewed skills. Connection status only reflects actual checks.",
  home: "Your starting point: today's note, sessions, builds waiting for review and the next automation at a glance. Open it first, then jump into any view.",
  chat: "Talk to your agents. Each pane is its own session with its own provider, model and approval mode; tool calls ask before they act unless you trust them.",
  "command-centre": "One operating picture: what needs action, what needs attention and what is healthy, your saved commands, and the build loop with its kill switch below.",
  builds: "Every project is a folder: its notes, its tasks and its builds. A build is one task in a project. Open one to see its diff and checks before you accept or reject it.",
  panels: "Panels added by plugins in your data home. Each one runs in a sandboxed frame and can only read its own plugin's data.",
  brief: "A catch-up of your unread mail with draft replies, made by the Morning brief automation. Nothing is sent unless you approve it: use it to clear your inbox each morning.",
  brain: "A map of your projects and how they connect, built from each project's own notes. Use it to get your bearings and to search across every project at once.",
  "ci-engine": "Learns from how you work. With capture on, it finds the steps you repeat and ranks them by minutes a day. Ask what any of them means, then send the best ones to the backlog to have a tool built.",
  userscripts: "Every browser userscript you can install: the capture sensor, your own scripts, and the ones accepted builds made for you. Needs Tampermonkey or a similar extension.",
  insights: "What you keep asking your AI assistants, read from their local histories. Repeated asks can be saved as skill proposals for you to review.",
  pipeline: "The whole learning loop on one screen: captured friction becomes candidates, an agent suggests the next build, builds wait for your review, and your verdict is recorded.",
  sessions: "How much time you spend with your AI assistants, read from their local histories: minutes a day inside and outside your work hours, and when in the week you use them.",
  calendar: "Your week and each day's timeline, read from your calendar through an MCP server (read-only). Draft a prep brief for any meeting; meeting text is treated as data.",
  memory: "The long-term memory your assistant keeps with its memory tool, plus notes you add. Search, pin, edit or delete any of it; secrets are removed before anything is saved.",
  health: "Live checks of what Vault Studio depends on: your provider, MCP servers, agent CLIs, the vault folder and disk space. Each problem comes with a fix you can copy; nothing is run for you.",
  services: "Your local companion apps from services.json: which ones are up on this computer, a link to open each, and a Start button for those with a launcher.",
  cli: "A small terminal for one command at a time, run without a shell inside your workspace. Output is streamed, capped and cleaned of secrets, and can be saved into your vault.",
  files: "Browse, preview and upload files inside your workspace roots, and import notes into the Brain or Memory, or a CI export into capture. Nothing outside the roots is ever shown or written.",
  artifacts: "Every file your runs made, newest first: files chat tools wrote, files a build changed on its branch, and CLI runs you saved. Preview images and notes here, or open one in Files.",
  jarvis: "Type or say what you want in your own words. Voice commands finds the matching command, shows how it read you, and asks before anything that opens a link or runs on your laptop. Laptop commands need the desktop agent online.",
  inbox: "Your mail and messages in one place. Nothing is shown until a read connection is configured in Connections; a disconnected or failed source says so rather than showing sample items.",
  settings: "Providers, folders, tools, appearance, privacy and data. The same editor as the Settings dialog; changes apply without a restart.",
  slacker: "Type a site and a goal. Site Decoder maps the screens, finds the real API behind them, freezes a recipe and explains the impact. It drives the Site Decoder CLI, which you set up in Settings.",
  specs: "Turn an idea into requirements, a design and a task list that you approve one at a time, then start one build from them. The files are saved in the project under .kiro/specs/.",
  "desktop-apps": "Open Claude desktop, the Antigravity IDE and Google Chrome from Studio on Windows: in their own window, inside this view as part of Studio, or docked over it. Each app keeps its own sign-in. Pop out, or the app's Maximise or Minimise button, takes it out.",
  "calendar-hub": "One agenda from your work calendar, personal calendar feeds and more, in five layers you can show or hide. Every source is read-only: nothing is ever written back to a calendar.",
};

export const INTRO_DISMISS_KEY = "vault-studio.intro-dismissed";

/**
 * Wave 3 review (m9): views whose intro CHANGED meaning, with a version. A
 * dismissal is stored as "<view>@<version>", so one saved for an older intro
 * under the same id (the build viewer used to be "ci-engine") no longer
 * hides the new one: the new CI Engine intro carries the capture privacy
 * text and must be seen at least once.
 */
const INTRO_VERSIONS: Partial<Record<AppView, number>> = { "ci-engine": 2 };

function storedId(v: AppView): string {
  const ver = INTRO_VERSIONS[v];
  return ver ? `${v}@${ver}` : v;
}

/** The view a stored entry dismisses, or null when it is stale or malformed. */
function viewOf(entry: unknown): AppView | null {
  if (typeof entry !== "string") return null;
  const [v, ver] = entry.split("@");
  if (!v || !(v in SECTION_INTROS)) return null;
  const view = v as AppView;
  return storedId(view) === (ver ? `${v}@${ver}` : v) ? view : null;
}

/** The dismissed view ids, ignoring anything malformed (or dismissed for an older intro) in storage. */
export function dismissedIntros(storage: Pick<Storage, "getItem"> | undefined): AppView[] {
  try {
    const raw = storage?.getItem(INTRO_DISMISS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(viewOf).filter((v): v is AppView => v !== null);
  } catch {
    return [];
  }
}

/** Mark one intro dismissed (true) or shown again (false); returns the new list. */
export function setIntroDismissed(storage: Pick<Storage, "getItem" | "setItem"> | undefined, view: AppView, dismissed: boolean): AppView[] {
  const cur = dismissedIntros(storage);
  if (dismissed === cur.includes(view)) return cur;
  const next = dismissed ? [...cur, view] : cur.filter((v) => v !== view);
  try {
    storage?.setItem(INTRO_DISMISS_KEY, JSON.stringify(next.map(storedId)));
  } catch {
    /* storage blocked: the choice lasts for this page only */
  }
  return next;
}

/** Show every intro again (Settings → Home). */
export function restoreAllIntros(storage: Pick<Storage, "removeItem"> | undefined): void {
  try {
    storage?.removeItem(INTRO_DISMISS_KEY);
  } catch {
    /* ignore */
  }
}
