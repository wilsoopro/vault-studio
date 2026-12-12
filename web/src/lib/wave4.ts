/**
 * web/src/lib/wave4.ts — pure helpers behind the wave 4 views (no DOM):
 * the Command Centre's four summary tiles, how a saved command's argv is
 * shown, which preset chips a pane offers, and the Pipeline's stage strip.
 */
import type { CommandCentreSnapshot, CommandCentreTone, DeckPreset, PipelineSnapshot } from "@shared/types";

export interface SummaryTile {
  label: string;
  value: number;
  tone: CommandCentreTone;
}

/** Needs action / Attention / Healthy / Domains, as in the old dashboard. */
export function summaryTiles(s: CommandCentreSnapshot["summary"]): SummaryTile[] {
  return [
    { label: "Needs action", value: s.errors, tone: "error" },
    { label: "Attention", value: s.attention, tone: "warn" },
    { label: "Healthy", value: s.healthy, tone: "ok" },
    { label: "Domains", value: s.domains, tone: "idle" },
  ];
}

/** The Voice commands card's id in the snapshot (server/jarvis.ts cardSummary). */
export const VOICE_COMMANDS_CARD_ID = "jarvis";

/**
 * The cards and tile counts to draw. The server cannot see this browser's
 * Voice commands switch, so its card is dropped here while the switch is off,
 * and the tiles are counted again from the cards that are left.
 */
export function shownPicture(snap: Pick<CommandCentreSnapshot, "summary" | "domains">, voiceCommands: boolean): Pick<CommandCentreSnapshot, "summary" | "domains"> {
  if (voiceCommands || !snap.domains.some((d) => d.id === VOICE_COMMANDS_CARD_ID)) return snap;
  const domains = snap.domains.filter((d) => d.id !== VOICE_COMMANDS_CARD_ID);
  const count = (tone: CommandCentreTone) => domains.filter((d) => d.tone === tone).length;
  return { domains, summary: { errors: count("error"), attention: count("warn"), healthy: count("ok"), idle: count("idle"), domains: domains.length } };
}

/**
 * An argv for DISPLAY only (the server never joins it into a shell line).
 * Args a reader could misread (spaces, quotes, shell characters, empty) are
 * single-quoted POSIX style, so what is shown is exactly one word per arg.
 */
export function formatArgv(argv: readonly string[]): string {
  return argv.map((a) => (a !== "" && /^[A-Za-z0-9_./:=@%+,-]+$/.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`)).join(" ");
}

/** Chips for a pane: every global preset, plus the ones for this pane's agent. */
export function presetsForAgent(presets: readonly DeckPreset[], agent: string | undefined): DeckPreset[] {
  return presets.filter((p) => !p.agent || (agent !== undefined && p.agent === agent));
}

export interface StageCell {
  id: string;
  label: string;
  value: number;
  /** The view that owns the stage (its numbers come from that view's API). */
  view: string;
}

/** Capture -> Mine -> Candidates -> Decide -> Build -> Learn, each with its headline number and owning view. */
export function stageStrip(s: Pick<PipelineSnapshot, "capture" | "mine" | "candidates" | "decide" | "build" | "learn">): StageCell[] {
  return [
    { id: "capture", label: "Capture", value: s.capture.events, view: "ci-engine" },
    { id: "mine", label: "Mine", value: s.mine.candidates, view: "ci-engine" },
    { id: "candidates", label: "Candidates", value: s.candidates.queued, view: "command-centre" },
    { id: "decide", label: "Decide", value: s.decide.picks, view: "pipeline" },
    { id: "build", label: "Build", value: s.build.ready, view: "builds" },
    { id: "learn", label: "Learn", value: s.learn.accepted, view: "builds" },
  ];
}
