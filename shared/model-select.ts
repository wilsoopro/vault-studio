/**
 * shared/model-select.ts — the model-preselection rule for the chat composer.
 *
 * Kept here (not in the web bundle) as a pure function so it can be unit-tested
 * under the Node vitest project and reused by the composer. It NEVER fabricates
 * a model id: it only returns the configured default, the model the user last
 * picked on that provider, or an id the provider actually reported.
 */
import type { Model } from "./types.js";

/**
 * Choose which model to preselect for a provider (D2, model picker D11):
 *  1. the model the user last picked on this provider (`lastUsed`), when the
 *     provider still offers it, or when its list is not known yet (nothing
 *     can disprove the pick);
 *  2. the saved default model when `provider` is the default provider AND a
 *     default is configured (even before the model list has loaded, and even
 *     if the id is not in the list — the composer still shows it as selected);
 *  3. the provider's own default row (a CLI's "default": the CLI picks);
 *  4. otherwise the first model the provider lists, once the list has loaded;
 *  5. otherwise undefined (nothing to select yet — e.g. list still loading).
 */
export function pickModelForProvider(
  provider: string | undefined,
  defaultProvider: string | undefined,
  defaultModel: string | null | undefined,
  models: Model[] | undefined,
  lastUsed?: string,
): string | undefined {
  if (!provider) return undefined;
  const known = models && models.length > 0 ? models : undefined;
  if (lastUsed && (!known || known.some((m) => m.id === lastUsed))) return lastUsed;
  if (provider === defaultProvider && defaultModel) return defaultModel;
  if (!known) return undefined;
  return (known.find((m) => m.isDefault) ?? known[0])!.id;
}
