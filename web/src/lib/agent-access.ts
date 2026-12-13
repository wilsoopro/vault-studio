/**
 * web/src/lib/agent-access.ts — what an agent may use, as choices to pick
 * instead of ids to type (Settings > Agents).
 *
 * The stored values do not change (shared/types.ts AgentSpecSchema):
 *   tools       omitted = every built-in tool; [] = none; else the tool ids
 *   mcpServers  [] = no connected app; ["*"] = every app; else the app ids
 *
 * The form keeps each list as the text the "Type the names instead" box
 * shows, plus the choice picked above it, so an id this file does not know
 * (a tool from a plugin, an app that was removed) is kept as typed and
 * never dropped.
 */

/** One row of the built-in tools tick list: a plain name for one or more tool ids. */
export interface ToolGroup {
  id: string;
  name: string;
  /** One help line, 12 words or fewer. */
  help: string;
  /** The real tool ids (server/tools/builtins), in the order they are stored. */
  tools: readonly string[];
}

export const TOOL_GROUPS: readonly ToolGroup[] = [
  { id: "read", name: "Read files", help: "Open files and list folders in your allowed folders.", tools: ["read_file", "list_dir"] },
  { id: "change", name: "Change files", help: "Create new files and change ones that exist.", tools: ["write_file", "edit_file"] },
  { id: "search", name: "Search files", help: "Find files by name or by the words inside.", tools: ["glob", "grep"] },
  { id: "run", name: "Run commands", help: "Run programs on this computer. The most powerful tool.", tools: ["shell"] },
  { id: "web", name: "Open web pages", help: "Read a page from the internet.", tools: ["web_fetch"] },
  { id: "notes", name: "Notes", help: "Keep notes it can read again in later chats.", tools: ["memory"] },
  { id: "todo", name: "To-do list", help: "Keep a list of steps while it works.", tools: ["todo"] },
  { id: "helper", name: "Start a helper", help: "Hand part of a job to another agent.", tools: ["spawn_subagent"] },
  { id: "decode", name: "Decode a website", help: "Map a website with Site Decoder, if it is set up.", tools: ["site_decoder"] },
];

/** "Read only": the tools that look and never change anything. */
export const READ_ONLY_TOOLS: readonly string[] = TOOL_GROUPS.filter((g) => g.id === "read" || g.id === "search").flatMap((g) => g.tools);

export type ToolsMode = "all" | "read" | "choose";
export type AppsMode = "none" | "all" | "choose";

/** The stored value that means every connected app. */
export const ALL_APPS = "*";

/** The ids in a typed list: split on commas, trimmed, blanks and repeats dropped, order kept. */
export function parseIds(text: string): string[] {
  return [...new Set(text.split(",").map((t) => t.trim()).filter(Boolean))];
}

/** The text the "Type the names instead" box shows for a list. */
export function idsText(ids: readonly string[]): string {
  return ids.join(", ");
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));

/** Which of the three tool choices a stored value is. */
export function toolsModeOf(tools: readonly string[] | undefined): ToolsMode {
  if (tools === undefined) return "all";
  return sameSet([...new Set(tools)], READ_ONLY_TOOLS) ? "read" : "choose";
}

/** The value to store for a tool choice: omitted for all, else the ids as listed. */
export function storedTools(mode: ToolsMode, text: string): string[] | undefined {
  if (mode === "all") return undefined;
  return mode === "read" ? [...READ_ONLY_TOOLS] : parseIds(text);
}

/** The text a tool choice starts from when it is picked. "Choose..." keeps a list that is already there. */
export function toolsTextFor(mode: ToolsMode, text: string): string {
  if (mode === "all") return "";
  if (mode === "read") return idsText(READ_ONLY_TOOLS);
  // Coming from "All tools": start with everything ticked, so unticking takes away.
  return parseIds(text).length > 0 ? text : idsText(TOOL_GROUPS.flatMap((g) => g.tools));
}

/** The groups whose every tool is in the list (their boxes are ticked). */
export function tickedGroups(ids: readonly string[]): string[] {
  return TOOL_GROUPS.filter((g) => g.tools.every((t) => ids.includes(t))).map((g) => g.id);
}

/** Tick or untick one group: its tools are added at the end or taken out; every other id stays where it is. */
export function toggleGroup(ids: readonly string[], groupId: string, on: boolean): string[] {
  const group = TOOL_GROUPS.find((g) => g.id === groupId);
  if (!group) return [...ids];
  const rest = ids.filter((t) => !group.tools.includes(t));
  return on ? [...rest, ...group.tools] : rest;
}

/** Ids no ticked box stands for: a name this app does not know, or half of a group. Kept, and shown under the fold. */
export function keptToolIds(ids: readonly string[]): string[] {
  const covered = new Set(TOOL_GROUPS.filter((g) => tickedGroups(ids).includes(g.id)).flatMap((g) => g.tools));
  return ids.filter((t) => !covered.has(t));
}

/** Which of the three app choices a stored value is. */
export function appsModeOf(apps: readonly string[] | undefined): AppsMode {
  if (!apps || apps.length === 0) return "none";
  return apps.includes(ALL_APPS) ? "all" : "choose";
}

/** The value to store for an app choice: [] for none, ["*"] for all, else the ids as listed. */
export function storedApps(mode: AppsMode, text: string): string[] {
  if (mode === "none") return [];
  return mode === "all" ? [ALL_APPS] : parseIds(text);
}

/** The text an app choice starts from when it is picked. "Choose..." keeps the ids that are already there. */
export function appsTextFor(mode: AppsMode, text: string): string {
  if (mode === "none") return "";
  if (mode === "all") return ALL_APPS;
  return idsText(parseIds(text).filter((id) => id !== ALL_APPS));
}

/** Tick or untick one app. */
export function toggleApp(ids: readonly string[], appId: string, on: boolean): string[] {
  const rest = ids.filter((id) => id !== appId);
  return on ? [...rest, appId] : rest;
}

/** Stored app ids that are not one of the user's apps any more. Kept, and shown under the fold. */
export function keptAppIds(ids: readonly string[], known: readonly string[]): string[] {
  return ids.filter((id) => id !== ALL_APPS && !known.includes(id));
}
