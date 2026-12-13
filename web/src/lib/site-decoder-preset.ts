/**
 * web/src/lib/site-decoder-preset.ts — what pressing a "Quick setup" preset
 * saves (no React). A preset saves at once, so the body holds only the keys
 * the preset itself names. Nothing typed under Advanced and not yet saved is
 * sent along.
 */
import type { SlackerPreset, SlackerSettingsView } from "@shared/types";

export interface PresetBody {
  command?: string;
  home?: string;
  model?: string;
  extraArgs?: string[];
  env?: Record<string, string>;
}

/**
 * The PUT /api/slacker/settings body for `preset`.
 *
 * The server reads `env` as the WHOLE list (a name left out is removed), so
 * when the preset names any setting the list is rebuilt from what is SAVED:
 * each saved name keeps its stored value (`mask`), and the preset's names are
 * added. A preset value left empty keeps a stored value when there is one.
 */
export function presetBody(preset: SlackerPreset, savedEnv: SlackerSettingsView["env"], mask: string): PresetBody {
  const body: PresetBody = {};
  if (preset.command !== undefined) body.command = preset.command;
  if (preset.home !== undefined) body.home = preset.home;
  if (preset.model !== undefined) body.model = preset.model;
  if (preset.extraArgs !== undefined) body.extraArgs = preset.extraArgs;
  if (preset.env) {
    const kept = (stored: boolean): string => (stored ? mask : "");
    const env: Record<string, string> = Object.fromEntries(savedEnv.map((e) => [e.key, kept(e.set)]));
    for (const [key, value] of Object.entries(preset.env)) {
      const name = key.trim();
      if (name) env[name] = value || env[name] || "";
    }
    body.env = env;
  }
  return body;
}

/** The line after a preset is saved: what was used, and any setting that still needs a value. */
export function presetSavedLine(label: string, saved: SlackerSettingsView["env"]): string {
  const empty = saved.filter((e) => !e.set).map((e) => e.key);
  return empty.length ? `Saved from "${label}". Open Advanced and give ${empty.join(", ")} a value.` : `Saved from "${label}".`;
}
