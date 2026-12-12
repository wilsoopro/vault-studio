/**
 * web/src/lib/main-form.ts — the values the one sticky Save sends (providers,
 * the AI for new chats, the safety level, model prices), with no React:
 *
 *  - `mainFormFromConfig`: the form as a stored config fills it;
 *  - `mergeMainForm`: what the form becomes when the stored config changes
 *    while the form holds unsaved edits (a sibling section saved: the AWS
 *    Bedrock card, the setup wizard, another tab). Every field the user did
 *    not touch follows the new config; every field the user changed keeps the
 *    user's value. Nothing typed is dropped and nothing is asked;
 *  - `fillAwsProfiles`: the AWS profile autofill, applied to the form AND to
 *    its baseline, so a form nobody touched never reads as "unsaved".
 */
import type { ModelPrice } from "@shared/types";
import type { ProviderInput, PublicConfig } from "../api/client";
import { providerDraftsFrom } from "./provider-drafts";

export interface MainFormValues {
  providers: Record<string, ProviderInput>;
  defaultProvider: string;
  defaultModel: string;
  approvalDefault: string;
  modelPrices: Record<string, ModelPrice>;
}

/** The form as `config` fills it. */
export function mainFormFromConfig(config: PublicConfig): MainFormValues {
  return {
    // The same entries the model picker's "Use for new chats" sends (lib/provider-drafts.ts).
    providers: providerDraftsFrom(config),
    defaultProvider: config.defaultProvider,
    defaultModel: config.defaultModel ?? "",
    approvalDefault: config.approvalDefault,
    modelPrices: config.modelPrices ?? {},
  };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** One value: the user's when they changed it from `base`, else the new stored one. */
function pick<T>(base: T, current: T, next: T): T {
  return same(base, current) ? next : current;
}

/**
 * A map of entries (providers by name, prices by model id), merged entry by
 * entry. An entry the user added or changed stays; one the user removed stays
 * removed; an untouched entry follows `next` (and goes when `next` dropped it);
 * an entry only `next` has (made elsewhere) is added. `fields`: also merge an
 * entry that all three have field by field.
 */
function mergeMap<T extends object>(base: Record<string, T>, current: Record<string, T>, next: Record<string, T>, fields: boolean): Record<string, T> {
  const out: Record<string, T> = {};
  for (const key of new Set([...Object.keys(current), ...Object.keys(next)])) {
    const b = base[key];
    const c = current[key];
    const n = next[key];
    if (c === undefined) {
      // Not in the form: removed by the user (it was in the baseline) or new in the stored config.
      if (b === undefined && n !== undefined) out[key] = n;
      continue;
    }
    if (b === undefined) {
      // Added by the user in the form.
      out[key] = c;
      continue;
    }
    if (same(b, c)) {
      // Untouched: follow the stored config, also when it removed the entry.
      if (n !== undefined) out[key] = n;
      continue;
    }
    if (n === undefined || !fields) {
      out[key] = c;
      continue;
    }
    const merged: Record<string, unknown> = {};
    for (const f of new Set([...Object.keys(b), ...Object.keys(c), ...Object.keys(n)])) {
      const v = pick((b as Record<string, unknown>)[f], (c as Record<string, unknown>)[f], (n as Record<string, unknown>)[f]);
      if (v !== undefined) merged[f] = v;
    }
    out[key] = merged as T;
  }
  return out;
}

/**
 * The stored config changed to `next` while the form shows `current`, which
 * started from `base`. With no unsaved edits the answer is `next`.
 */
export function mergeMainForm(base: MainFormValues, current: MainFormValues, next: MainFormValues): MainFormValues {
  return {
    providers: mergeMap(base.providers, current.providers, next.providers, true),
    defaultProvider: pick(base.defaultProvider, current.defaultProvider, next.defaultProvider),
    // A trimmed model id is the same id (as mainFormDirty reads it).
    defaultModel: base.defaultModel.trim() === current.defaultModel.trim() ? next.defaultModel : current.defaultModel,
    approvalDefault: pick(base.approvalDefault, current.approvalDefault, next.approvalDefault),
    modelPrices: mergeMap(base.modelPrices, current.modelPrices, next.modelPrices, false),
  };
}

/**
 * A Bedrock provider with no profile cannot list models, so blank profile and
 * region fields are filled from the AWS config file's profile names. Returns
 * the providers with the blanks filled and the names that changed (empty =
 * nothing to fill; the same object is returned).
 */
export function fillAwsProfiles(
  providers: Record<string, ProviderInput>,
  awsProfiles: readonly string[],
  awsRegions: Readonly<Record<string, string>>,
): { providers: Record<string, ProviderInput>; filled: string[] } {
  if (awsProfiles.length === 0) return { providers, filled: [] };
  const preferred = awsProfiles.find((p) => /bedrock/i.test(p)) ?? (awsProfiles.includes("default") ? "default" : awsProfiles[0]!);
  const filled: string[] = [];
  const next = { ...providers };
  for (const [name, d] of Object.entries(providers)) {
    if (d.type !== "bedrock") continue;
    const profile = d.profile?.trim() ? d.profile : preferred;
    const region = d.region?.trim() ? d.region : awsRegions[profile];
    if (profile !== d.profile || (region && region !== d.region)) {
      next[name] = { ...d, profile, ...(region ? { region } : {}) };
      filled.push(name);
    }
  }
  return filled.length === 0 ? { providers, filled } : { providers: next, filled };
}
