/**
 * shared/desktop-apps.ts — Desktop apps: Claude desktop, the Antigravity IDE and Google Chrome opened
 * from Studio, either in their own window or docked into the Desktop apps view. Windows only.
 *
 * Shared by the server (server/desktop-apps.ts, which runs scripts/windows/desktop-apps.ps1) and the
 * view (web/src/pages/DesktopApps.tsx).
 *
 * Docked is not embedded: a web page cannot hold another program's window. The helper keeps the app's
 * real window lined up over the view's pane and just above the Studio window, so it looks and moves
 * as if it were inside. The app keeps its own sign-in, settings and taskbar button.
 *
 * This computer only: the server refuses every request that does not come from this computer
 * (a paired phone, another device on the network).
 */
import { z } from "zod";

export const DESKTOP_APP_IDS = ["claude", "antigravity", "chrome"] as const;
export type DesktopAppId = (typeof DESKTOP_APP_IDS)[number];
export const DesktopAppIdSchema = z.enum(DESKTOP_APP_IDS);

export interface DesktopAppLabel {
  name: string;
  maker: string;
  download: string;
  /** Said before docking when the app has several windows: which one is docked. */
  dockNote?: string;
}

export const DESKTOP_APP_LABELS: Readonly<Record<DesktopAppId, DesktopAppLabel>> = Object.freeze({
  claude: { name: "Claude", maker: "Anthropic", download: "https://claude.com/download" },
  antigravity: { name: "Antigravity", maker: "Google", download: "https://antigravity.google/download" },
  chrome: {
    name: "Chrome",
    maker: "Google",
    download: "https://www.google.com/chrome/",
    dockNote: "Your largest Chrome window is docked; your other Chrome windows stay where they are.",
  },
});

/** Where a dock session is. `ended` and `error` are final. */
export type DockState = "starting" | "launching" | "waiting-studio" | "docked" | "hidden" | "ended" | "error";

/** Why a dock session ended. */
export type DockEndReason =
  | "released" // Pop out (or Open in its own window): the app went back to its own place
  | "moved" // the user dragged or resized the app window
  | "maximized"
  | "minimized"
  | "app-closed"
  | "studio-closed" // the Studio window it was docked into closed
  | "shown-by-you" // the user brought the app back while the view was hidden
  | "server"; // Studio stopped, or the helper stopped without saying why

export interface DockSessionView {
  /** Names this session in later requests (random, 32 hex characters). */
  session: string;
  /** Until docked, the page shows `[vs-dock:<marker>]` in its title so the helper can find this Studio window. */
  marker: string;
  state: DockState;
  reason?: DockEndReason;
  /** The helper's own words when it failed. */
  message?: string;
}

export interface DesktopAppView {
  id: DesktopAppId;
  /** The Start menu name when it is installed ("Antigravity IDE"), else the product name. */
  name: string;
  maker: string;
  /** The maker's download page, for an app that is not installed. */
  download: string;
  /** Installed for the Windows user that runs Studio. */
  installed: boolean;
  /** It has a window open right now. */
  running: boolean;
  version?: string;
  /** The latest dock session for this app (also an ended one, so the view can say why it ended). */
  dock?: DockSessionView;
}

export interface DesktopAppList {
  /** False when Studio does not run on Windows: nothing can be opened from here. */
  supported: boolean;
  /**
   * False when this request does not come from a Studio window on the computer that runs Studio
   * (a paired phone, another device on the network, a remote address): it can open nothing, and
   * the server refuses its open and dock requests (403).
   */
  fromThisComputer: boolean;
  /** The server's process.platform. */
  hostPlatform: string;
  apps: DesktopAppView[];
  /** Why detection failed, when it did. */
  error?: string;
}

const SessionIdSchema = z.string().regex(/^[0-9a-f]{32}$/, "a session id");
const CoordSchema = z.number().min(-100_000).max(100_000);
const SizeSchema = z.number().min(1).max(100_000);

/** Where the pane is: CSS pixels relative to the page viewport, plus the viewport size and devicePixelRatio. */
export const DockGeometrySchema = z
  .object({ session: SessionIdSchema, x: CoordSchema, y: CoordSchema, w: SizeSchema, h: SizeSchema, vw: SizeSchema, vh: SizeSchema, dpr: z.number().min(0.25).max(8) })
  .strict();
export type DockGeometry = z.infer<typeof DockGeometrySchema>;

/** The view was hidden (another view, another tab) or shown again. */
export const DockVisibilitySchema = z.object({ session: SessionIdSchema, visible: z.boolean() }).strict();

export const DockSessionRefSchema = z.object({ session: SessionIdSchema }).strict();

/** True while the session can still be told where the pane is. */
export function dockIsActive(v: Pick<DockSessionView, "state"> | undefined): boolean {
  return v !== undefined && v.state !== "ended" && v.state !== "error";
}

/** The text the page puts in its title while the helper looks for this Studio window. */
export function dockTitleMarker(marker: string): string {
  return `[vs-dock:${marker}]`;
}
