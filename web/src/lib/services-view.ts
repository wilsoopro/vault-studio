/**
 * web/src/lib/services-view.ts — edition 3 (package C): what the Services
 * tiles, the quick-launch dock and the Legacy commands list show.
 *
 *  - osLabel / onlyLabel / onlyNote: the "Windows only" badge and the
 *    sentence under it, from an entry's `platforms` (or, when it names none
 *    but still cannot run here, the Windows-program rule the server applies).
 *  - groupServices: Running / Available / Not available here.
 *  - quickLaunchCommands / dockVisible: the dock's contents (whether its
 *    Start JARVIS button shows is lib/jarvis.ts jarvisLauncherShown, the
 *    same per-browser switch as the floating orb).
 *
 * Pure functions, so the vitest run checks them without a browser.
 */
import type { SavedCommandView, ServiceView } from "../../../shared/types";

const OS_LABEL: Record<string, string> = { win32: "Windows", darwin: "macOS", linux: "Linux" };

/** A process.platform value as people say it ("win32" -> "Windows"). */
export function osLabel(platform: string): string {
  return OS_LABEL[platform] ?? platform;
}

/**
 * The badge for an entry that cannot run on this host: "Windows only", or
 * "Windows or macOS only". Without `platforms` the server blocked it for
 * needing a Windows program (powershell, a .ps1 …), so it is Windows only.
 */
export function onlyLabel(platforms: readonly string[] | undefined): string {
  const list = platforms && platforms.length > 0 ? platforms : ["win32"];
  return `${list.map(osLabel).join(" or ")} only`;
}

/** The sentence under the badge. The Windows one is the old dashboard's own wording. */
export function onlyNote(platforms: readonly string[] | undefined): string {
  const list = platforms && platforms.length > 0 ? platforms : ["win32"];
  if (list.length === 1 && list[0] === "win32") return "Windows only — open the Vault on your Windows laptop.";
  return `${onlyLabel(list)} — open the Vault on a ${list.map(osLabel).join(" or ")} computer.`;
}

export type ServiceGroup = "running" | "available" | "elsewhere";

export const SERVICE_GROUP_LABEL: Record<ServiceGroup, string> = {
  running: "Running",
  available: "Available",
  elsewhere: "Not available here",
};

/** Which group a tile sits in: online (or started here) / can be used here / another OS only. */
export function serviceGroup(s: ServiceView): ServiceGroup {
  if (!s.problem && (s.online || s.running)) return "running";
  if (!s.problem && s.platformBlocked) return "elsewhere";
  return "available";
}

/** The tiles in the three groups, each in file order. Empty groups are kept (the caller hides them). */
export function groupServices(services: readonly ServiceView[]): { group: ServiceGroup; services: ServiceView[] }[] {
  const order: ServiceGroup[] = ["running", "available", "elsewhere"];
  return order.map((group) => ({ group, services: services.filter((s) => serviceGroup(s) === group) }));
}

/** The commands the dock shows: flagged quickLaunch and valid (a blocked one is shown, disabled). */
export function quickLaunchCommands(commands: readonly SavedCommandView[]): SavedCommandView[] {
  return commands.filter((c) => c.quickLaunch && !c.problem);
}

/** The dock is hidden only when it would be empty (no quick-launch commands and the JARVIS launcher hidden). */
export function dockVisible(quick: readonly SavedCommandView[], jarvisOn: boolean): boolean {
  return quick.length > 0 || jarvisOn;
}
