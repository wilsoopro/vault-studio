/**
 * web/src/lib/intro.ts — when the opening "vault door" intro runs (wave 1, #1).
 *
 * Once per TAB: the flag is sessionStorage, which belongs to one tab, so a
 * reload keeps it but every new tab (and a new window) plays the intro again,
 * as the old dashboard did. The automations it starts are guarded on the
 * server instead (POST /api/intro/run-automations: at most once per 10
 * minutes across all tabs). `?intro=force` replays it, `?intro=skip` never
 * shows it. prefers-reduced-motion skips the visual but still asks for the
 * first-open automations ("silent").
 */
export type IntroDecision = "play" | "silent" | "off";

export const INTRO_PLAYED_KEY = "vault-studio.intro-played";

export function decideIntro(opts: { search: string; played: boolean; reducedMotion: boolean }): IntroDecision {
  const override = new URLSearchParams(opts.search).get("intro");
  if (override === "skip") return "off";
  if (override !== "force" && opts.played) return "off";
  return opts.reducedMotion ? "silent" : "play";
}

/** What GET /api/assets/intro reports. */
export interface IntroManifest {
  webm: boolean;
  mp4: boolean;
  poster: boolean;
}

/** The <video> sources (webm first: smaller) and poster for the assets that exist. */
export function introSources(m: IntroManifest): { sources: { src: string; type: string }[]; poster: string | undefined } {
  const sources: { src: string; type: string }[] = [];
  if (m.webm) sources.push({ src: "/api/assets/intro/vault-open.webm", type: "video/webm" });
  if (m.mp4) sources.push({ src: "/api/assets/intro/vault-open.mp4", type: "video/mp4" });
  return { sources, poster: sources.length > 0 && m.poster ? "/api/assets/intro/vault-open-poster.jpg" : undefined };
}
