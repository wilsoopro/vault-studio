/**
 * shared/settings-paths.ts — where each thing lives in Settings, as the text a
 * user reads ("Settings > Workspace > Folders"). Every on-screen message and
 * server error that points into Settings uses one of these, so a path cannot
 * go stale in one place only.
 *
 * The tab and section names repeat the titles in
 * web/src/lib/settings-layout.ts (SETTINGS_TABS) and the headings the
 * sections draw. web/src/lib/settings-paths.test.ts fails when the titles
 * drift; server/settings-paths.test.ts fails when a heading drifts or a
 * source file spells a stale Settings path by hand.
 */

const SEP = " > ";
const path = (...parts: string[]): string => ["Settings", ...parts].join(SEP);

const TOOLS = "Tools & connections";
const WORKSPACE = "Workspace";
const ASSISTANT = "Assistant";
const LOOK = "Look & devices";
const ADVANCED = "Advanced";
const NOTES = "Home and notes";

export const SETTINGS_PATHS = {
  /** The AI used for new chats, its key and its sign-in. */
  ai: path(TOOLS, "Your AI"),
  /** Apps (MCP servers): add, turn on, test. */
  apps: path(TOOLS, "Apps"),
  /** Provider cards and model prices. */
  providersAndPrices: path(TOOLS, ADVANCED, "AI services and prices"),
  /** AI tools on this computer (agent CLIs). */
  agentClis: path(TOOLS, ADVANCED, "AI tools on this computer"),
  siteDecoder: path(TOOLS, ADVANCED, "Site Decoder"),
  skills: path(TOOLS, ADVANCED, "Skills"),
  /** The saved agents: instructions, tools, apps, safety level. */
  agents: path(ASSISTANT, "Agents"),
  /** The folders Studio may use. */
  folders: path(WORKSPACE, "Folders"),
  /** Greeting, time zone, notes vault, and the blocks below. */
  notes: path(WORKSPACE, NOTES),
  dailyBrief: path(WORKSPACE, NOTES, "Daily brief"),
  calendar: path(WORKSPACE, NOTES, "Work hours and calendar"),
  /** The limits of the page that runs programs by name (the CLI panel). */
  cliPanel: path(WORKSPACE, NOTES, "Command panel"),
  digests: path(WORKSPACE, NOTES, "Digests"),
  voice: path(ASSISTANT, ADVANCED, "Voice commands"),
} as const;

/** The four tab titles, for the test that compares them with SETTINGS_TABS. */
export const SETTINGS_PATH_TABS: readonly string[] = [TOOLS, WORKSPACE, ASSISTANT, LOOK];

/** Each tab's section titles, for the tests: one compares them with SETTINGS_TABS, one scans the source with them. */
export const SETTINGS_PATH_SECTIONS: Readonly<Record<string, readonly string[]>> = {
  [TOOLS]: ["Your AI", "Apps"],
  [WORKSPACE]: ["Folders", NOTES],
  [ASSISTANT]: ["Safety level", "Agents"],
  [LOOK]: ["Appearance", "Phone"],
};

/** The fold every tab has under its sections. */
export const SETTINGS_PATH_ADVANCED = ADVANCED;
