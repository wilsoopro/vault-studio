/**
 * web/src/lib/views.ts — the top-level views and which one a tab opens on.
 *
 * Wave 1 (#2): Home is first and is where a new tab lands. Within a tab the
 * last view is remembered (sessionStorage), so a reload returns to it, and
 * `?view=<id>` deep-links to one (unknown ids are ignored).
 *
 * Wave 2 adds the Morning brief (#3) and Vault Brain (#5) views.
 *
 * Wave 3 renames the build list/diff viewer to "Builds" (id `builds`) so
 * "CI Engine" means capture + mining again (#10b), and adds the CI Engine,
 * Userscripts (#9) and Insights (#11) views. A tab that remembered the old
 * `ci-engine` build viewer now opens the new CI Engine view; Builds is one
 * click (or Alt+4) away.
 *
 * Wave 4 adds the Pipeline view (#8), the eleventh. Alt+1..9 and Alt+0 reach
 * the first ten; Pipeline is one click away (and in the command palette).
 *
 * Wave 5 adds Sessions (#12), Calendar (#13) and Memory (#14), also one
 * click (or the palette) away. The usage budget (#17) lives in Usage.
 *
 * Wave 6 adds the ops surfaces: Health (#18), Services (#19) and the CLI
 * panel (#20), also without an Alt shortcut.
 *
 * Overhaul W2-D adds Files (browse, preview, upload and import inside the
 * workspace roots), in the Workspace group, without an Alt shortcut.
 *
 * S4 adds Artifacts (every file chat runs, builds and CLI saves made), in
 * the Workspace group after Files. Alt+1..0 are all taken, so it has none.
 *
 * Edition 3 (B) adds JARVIS (the command HUD ported from the desktop agent),
 * in the Workspace group after the Command Centre, without an Alt shortcut;
 * Ctrl+Alt+J opens it as an overlay from any view (components/JarvisHost.tsx).
 * Edition 3 (package A) adds Slacker (type a site; an external CLI maps its
 * screens and real API and freezes a recipe), in the Workspace group after
 * Userscripts, appended to APP_VIEWS so the Alt shortcuts do not move.
 *
 * Specs (Spec Builder, native) is appended after Site Decoder, also without
 * an Alt shortcut, and listed in Work right after the Command Centre.
 *
 * Desktop apps (Claude desktop, the Antigravity IDE and Google Chrome, opened or docked;
 * Windows only) is appended, without an Alt shortcut, and listed in Work
 * right after the Command Centre.
 *
 * Calendar Hub (one agenda from several read-only sources, in five layers)
 * is appended last, without an Alt shortcut, and listed in Inbox after Calendar.
 */
export type AppView = "home" | "chat" | "command-centre" | "builds" | "panels" | "brief" | "brain" | "ci-engine" | "userscripts" | "insights" | "pipeline" | "sessions" | "calendar" | "memory" | "health" | "services" | "cli" | "files" | "artifacts" | "jarvis" | "slacker" | "specs" | "connections" | "inbox" | "settings" | "desktop-apps" | "calendar-hub";

export const APP_VIEWS: readonly { id: AppView; label: string; short: string }[] = [
  { id: "home", label: "Home", short: "Home" },
  { id: "chat", label: "Chat", short: "Chat" },
  { id: "command-centre", label: "Command Centre", short: "Command" },
  // One word everywhere: "Project". The id stays `builds` so links and test ids keep working.
  { id: "builds", label: "Projects", short: "Projects" },
  { id: "panels", label: "Panels", short: "Panels" },
  { id: "brief", label: "Daily brief", short: "Brief" },
  { id: "brain", label: "Vault Brain", short: "Brain" },
  { id: "ci-engine", label: "CI Engine", short: "CI" },
  { id: "userscripts", label: "Userscripts", short: "Scripts" },
  { id: "insights", label: "Insights", short: "Insights" },
  { id: "pipeline", label: "Pipeline", short: "Pipeline" },
  { id: "sessions", label: "Sessions", short: "Sessions" },
  { id: "calendar", label: "Calendar", short: "Calendar" },
  { id: "memory", label: "Memory", short: "Memory" },
  { id: "health", label: "Health", short: "Health" },
  { id: "services", label: "Services", short: "Services" },
  { id: "cli", label: "CLI", short: "CLI" },
  { id: "files", label: "Files", short: "Files" },
  { id: "artifacts", label: "Artifacts", short: "Artifacts" },
  { id: "jarvis", label: "Voice commands", short: "Voice" },
  { id: "slacker", label: "Site Decoder", short: "Decoder" },
  { id: "specs", label: "Specs", short: "Specs" },
  { id: "connections", label: "Connections", short: "Connect" },
  { id: "inbox", label: "Inbox", short: "Inbox" },
  { id: "settings", label: "Settings", short: "Settings" },
  { id: "desktop-apps", label: "Desktop apps", short: "Apps" },
  { id: "calendar-hub", label: "Calendar Hub", short: "Hub" },
];

/**
 * Phase B: the eight visible top-level destinations. They are a DERIVED
 * grouping over the unchanged view ids (every old `?view=` link, the command
 * palette and the sessionStorage value still work). The legacy Alt+1..9
 * and Alt+0 shortcuts (APP_VIEWS order) are UNCHANGED; destinations have none.
 */
export type DestinationId = "home" | "chat" | "work" | "inbox" | "knowledge" | "activity" | "connections" | "settings";

export interface Destination {
  id: DestinationId;
  label: string;
  /** Views inside it, first = default landing. Later ones are the nested tools. */
  views: readonly AppView[];
  /** Dialogs (not views) that belong to it. */
  overlays: readonly NavOverlay[];
}

/** Wave 7: the overlays the navigation opens (they are dialogs, not views). */
export type NavOverlay = "automations" | "lessons" | "usage" | "settings";

export const DESTINATIONS: readonly Destination[] = [
  { id: "home", label: "Home", views: ["home"], overlays: [] },
  { id: "chat", label: "Chat", views: ["chat"], overlays: [] },
  { id: "work", label: "Work", views: ["command-centre", "desktop-apps", "specs", "pipeline", "builds", "ci-engine", "userscripts", "slacker", "jarvis", "cli", "health", "services", "panels"], overlays: ["automations"] },
  { id: "inbox", label: "Inbox", views: ["inbox", "brief", "calendar", "calendar-hub"], overlays: [] },
  { id: "knowledge", label: "Knowledge", views: ["brain", "memory", "files", "artifacts"], overlays: ["lessons"] },
  { id: "activity", label: "Activity", views: ["sessions", "insights"], overlays: ["usage"] },
  { id: "connections", label: "Connections", views: ["connections"], overlays: [] },
  { id: "settings", label: "Settings", views: ["settings"], overlays: [] },
];

/** The destination a view lives in. */
export function destinationOf(view: AppView): Destination {
  return DESTINATIONS.find((d) => d.views.includes(view)) ?? DESTINATIONS[0]!;
}

/** The keyboard shortcut of the view at `index` in APP_VIEWS (Alt+1..9, then Alt+0), or null past the tenth. */
export function viewShortcut(index: number): string | null {
  if (index < 0 || index > 9) return null;
  return `Alt+${(index + 1) % 10}`;
}

/** Display form of "Alt+3": "⌥3" on a Mac, "Alt+3" elsewhere (Windows/Linux have no Option key). */
export function shortcutLabel(shortcut: string, platform: string = typeof navigator === "undefined" ? "" : navigator.platform): string {
  return /mac|iphone|ipad/i.test(platform) ? shortcut.replace("Alt+", "⌥") : shortcut;
}

/** The legacy shortcut of one view by id (APP_VIEWS order, unchanged). */
export function navShortcut(id: AppView): string | null {
  return viewShortcut(APP_VIEWS.findIndex((v) => v.id === id));
}

export const DEST_LAST_KEY = "vault-studio.dest-last";

/**
 * Where choosing a destination lands: the last nested view used in it when
 * that is still one of its views (and allowed), else its first view.
 * `hidden` lists views not offered right now (e.g. Panels with no plugins).
 */
export function destinationTarget(dest: Destination, last: Partial<Record<DestinationId, string>> | undefined, hidden: readonly AppView[] = []): AppView {
  const remembered = last?.[dest.id];
  const ok = dest.views.filter((v) => !hidden.includes(v));
  if (remembered && ok.includes(remembered as AppView)) return remembered as AppView;
  return ok[0] ?? dest.views[0]!;
}

export function readDestLast(storage: Pick<Storage, "getItem"> | undefined): Partial<Record<DestinationId, string>> {
  try {
    const raw = storage?.getItem(DEST_LAST_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? (parsed as Partial<Record<DestinationId, string>>) : {};
  } catch {
    return {};
  }
}

export function rememberDestView(storage: Pick<Storage, "getItem" | "setItem"> | undefined, view: AppView): void {
  try {
    const dest = destinationOf(view);
    const cur = readDestLast(storage);
    storage?.setItem(DEST_LAST_KEY, JSON.stringify({ ...cur, [dest.id]: view }));
  } catch {
    /* storage blocked: the nested choice is just not remembered */
  }
}

export const NAV_OVERLAYS: readonly { id: NavOverlay; label: string }[] = [
  { id: "automations", label: "Automations" },
  { id: "lessons", label: "Lessons" },
  { id: "usage", label: "Usage" },
  { id: "settings", label: "Settings" },
];

/**
 * Wave 7: `?view=<id>` for a view, keeping every other query parameter (deep
 * links). Wave 9: except `app` (lib/apps.ts): going to a view leaves the App.
 */
export function viewHref(search: string, id: AppView): string {
  const q = new URLSearchParams(search);
  q.set("view", id);
  q.delete("app");
  return `?${q.toString()}`;
}

export const VIEW_STORAGE_KEY = "vault-studio.view";

export function isAppView(v: unknown): v is AppView {
  return typeof v === "string" && APP_VIEWS.some((x) => x.id === v);
}

/** The view a page load opens: ?view=, else this tab's last view, else home. */
export function initialView(search: string, storage: Pick<Storage, "getItem"> | undefined): AppView {
  const fromUrl = new URLSearchParams(search).get("view");
  if (isAppView(fromUrl)) return fromUrl;
  try {
    const stored = storage?.getItem(VIEW_STORAGE_KEY);
    if (isAppView(stored)) return stored;
  } catch {
    /* storage blocked (private mode): fall through to home */
  }
  return "home";
}

export function rememberView(storage: Pick<Storage, "setItem"> | undefined, v: AppView): void {
  try {
    storage?.setItem(VIEW_STORAGE_KEY, v);
  } catch {
    /* storage blocked: the view just is not remembered */
  }
}

/**
 * Simple view (the default): the rail is a flat list of these six pages, in
 * this order, so a new user sees only what they need. Every other page stays
 * reachable by link, shortcut and the command palette, and "Show all tools"
 * brings the eight destinations back.
 */
export const SIMPLE_VIEWS: readonly AppView[] = ["home", "chat", "builds", "brain", "connections", "settings"];
export const ADVANCED_KEY = "vault-studio.show-all-tools";

/** One page in the rail. `extra`: the open page, shown although Simple view leaves it out. */
export interface RailEntry {
  view: AppView;
  extra: boolean;
}

/**
 * What this computer can run, as the server reports it. `undefined` = not
 * known yet (still loading).
 */
export interface ToolFacts {
  /** Installed plugin panels. */
  pluginCount: number | undefined;
  /** The Site Decoder program was found (auto-detected, or the saved command runs). */
  siteDecoder: boolean | undefined;
  /** Desktop apps can be opened from here (the server runs on Windows). */
  desktopApps: boolean | undefined;
  /** Voice commands is turned on in this browser (lib/jarvis.ts; off for a new user). */
  voiceCommands: boolean | undefined;
}

/**
 * Pages the menu does not offer because they cannot be used on this computer:
 * Panels with no plugin, Site Decoder without its program, Desktop apps off
 * Windows. A fact that is not known yet counts as "cannot", so an entry never
 * appears and then goes. Visibility only: every route still opens.
 */
export function unavailableViews(facts: ToolFacts): AppView[] {
  return [
    ...(facts.pluginCount ? [] : (["panels"] as const)),
    ...(facts.siteDecoder ? [] : (["slacker"] as const)),
    ...(facts.desktopApps ? [] : (["desktop-apps"] as const)),
    // Off means off: the page is not offered until it is turned on in Settings.
    ...(facts.voiceCommands ? [] : (["jarvis"] as const)),
  ];
}

/**
 * The pages the command palette offers as "Go to …". Site Decoder is left out
 * unless its program is known to be here (unknown counts as missing, as in
 * the menu). Its direct link still opens the one-line page.
 */
export function paletteViews<T extends { id: AppView }>(views: readonly T[], siteDecoder: boolean | undefined, voiceCommands: boolean): T[] {
  // Voice commands is offered only while it is turned on in this browser.
  return views.filter((v) => (v.id !== "slacker" || siteDecoder === true) && (v.id !== "jarvis" || voiceCommands));
}

/**
 * The one rule for which pages the rail shows, and in what order.
 * Simple view: the six, plus the current page as a seventh, marked entry when
 * it is not one of them (a link, shortcut or the palette opened it), so the
 * user can see where they are. All tools: every page in destination order.
 * `unavailable` lists pages that cannot be used here; they are left out of
 * the full list unless one is the page being shown.
 */
export function railEntries(showAll: boolean, current: AppView, unavailable: readonly AppView[] = []): RailEntry[] {
  if (showAll) {
    return DESTINATIONS.flatMap((d) => d.views)
      .filter((v) => v === current || !unavailable.includes(v))
      .map((view) => ({ view, extra: false }));
  }
  const six = SIMPLE_VIEWS.map((view) => ({ view, extra: false }));
  return SIMPLE_VIEWS.includes(current) ? six : [...six, { view: current, extra: true }];
}

export function readShowAllTools(storage: Pick<Storage, "getItem"> | undefined): boolean {
  try {
    return storage?.getItem(ADVANCED_KEY) === "1";
  } catch {
    return false;
  }
}

export function persistShowAllTools(storage: Pick<Storage, "setItem"> | undefined, on: boolean): void {
  try {
    storage?.setItem(ADVANCED_KEY, on ? "1" : "0");
  } catch {
    /* storage blocked: lasts for this page only */
  }
}

/** Wave 7: localStorage key for the collapsed desktop navigation rail. */
export const NAV_COLLAPSED_KEY = "vault-studio.nav-collapsed";

export function readNavCollapsed(storage: Pick<Storage, "getItem"> | undefined): boolean {
  try {
    return storage?.getItem(NAV_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function persistNavCollapsed(storage: Pick<Storage, "setItem"> | undefined, collapsed: boolean): void {
  try {
    storage?.setItem(NAV_COLLAPSED_KEY, collapsed ? "1" : "0");
  } catch {
    /* storage blocked: the rail just is not remembered */
  }
}
