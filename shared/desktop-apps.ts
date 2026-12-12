/**
 * shared/desktop-apps.ts — Desktop apps: Claude desktop, the Antigravity IDE and Google Chrome opened
 * from Studio, in their own window or held in the Desktop apps view (embedded or docked). Windows only.
 *
 * Shared by the server (server/desktop-apps.ts, which runs scripts/windows/desktop-apps.ps1) and the
 * view (web/src/pages/DesktopApps.tsx).
 *
 * Two ways to hold an app in the view's pane (DockMode):
 *  - embed (Open inside): the helper makes the app's real window a child of the Studio window, so
 *    Windows moves, clips and minimises it with Studio and it has no taskbar button of its own. The
 *    app shares the Studio window's fate: see docs/DESKTOP-APPS.md, "What embedding costs".
 *  - dock: the app stays a separate window that the helper keeps lined up over the pane and just
 *    above the Studio window. It keeps its own taskbar button.
 * Either way it is the app itself, with its own sign-in and settings; a web page cannot hold another
 * program's window, so nothing is copied into the page.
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
    dockNote: "Your largest Chrome window is used; your other Chrome windows stay where they are.",
  },
});

/** How a session holds the app: inside the Studio window, or as a separate window over the pane. */
export const DOCK_MODES = ["embed", "dock"] as const;
export type DockMode = (typeof DOCK_MODES)[number];
export const DockModeSchema = z.enum(DOCK_MODES);

/** An edge of an embedded app that can be outside the pane: the app will not get as small as the pane. */
export const DOCK_EDGES = ["bottom", "right"] as const;
export type DockEdge = (typeof DOCK_EDGES)[number];

/** Where a dock session is. `ended` and `error` are final. `docked` also covers an embedded app (see `embedded`). */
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
  /** What was asked for. */
  mode: DockMode;
  /** True while the app's window is part of the Studio window. */
  embedded?: boolean;
  /** True when embedding was asked for and Windows refused it: the app is docked instead. */
  embedFailed?: boolean;
  /**
   * While an embedded app will not get as small as the pane (it has a minimum size): its edges that
   * are cut off. Absent while it fits.
   */
  cutOff?: DockEdge[];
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

/**
 * When the page sent the request: `performance.timeOrigin + performance.now()`, in ms, a clock every
 * Studio page on this computer shares. The server acts only on the newest geometry, visibility and
 * embed request of a session, so the "hide" and "embed off" a page sends with keepalive as it unloads
 * cannot undo what the reloaded page has already asked for when they arrive late (measured 2026-12-11:
 * they did, and the app was left outside the Studio window, minimised). Optional, so a page loaded
 * before this field existed still works.
 */
const SentAtSchema = z.number().min(0).max(1e15);

/** Where the pane is: CSS pixels relative to the page viewport, plus the viewport size and devicePixelRatio. */
export const DockGeometrySchema = z
  .object({ session: SessionIdSchema, x: CoordSchema, y: CoordSchema, w: SizeSchema, h: SizeSchema, vw: SizeSchema, vh: SizeSchema, dpr: z.number().min(0.25).max(8), at: SentAtSchema.optional() })
  .strict();
export type DockGeometry = z.infer<typeof DockGeometrySchema>;

/** The view was hidden (another view, another tab) or shown again. */
export const DockVisibilitySchema = z.object({ session: SessionIdSchema, visible: z.boolean(), at: SentAtSchema.optional() }).strict();

export const DockSessionRefSchema = z.object({ session: SessionIdSchema }).strict();

/**
 * Open inside or Dock: which way to hold the app. No body, or no mode, means dock: only a page that
 * asks for embed also takes the app out of the Studio window before it unloads.
 */
export const DockStartSchema = z.object({ mode: DockModeSchema.optional() }).strict();

/**
 * The page asks for the app to be taken out of the Studio window (`embed: false`) before that window
 * closes or reloads, because Windows destroys a child window with its parent, and to be put back
 * (`embed: true`) once the page is running again. Only an `embed` session acts on it.
 */
export const DockEmbedSchema = z.object({ session: SessionIdSchema, embed: z.boolean(), at: SentAtSchema.optional() }).strict();

/** True while the session can still be told where the pane is. */
export function dockIsActive(v: Pick<DockSessionView, "state"> | undefined): boolean {
  return v !== undefined && v.state !== "ended" && v.state !== "error";
}

/** The text the page puts in its title while the helper looks for this Studio window. */
export function dockTitleMarker(marker: string): string {
  return `[vs-dock:${marker}]`;
}
