/**
 * shared/model-select.ts — the model-preselection rule for the chat composer.
 *
 * Kept here (not in the web bundle) as a pure function so it can be unit-tested
 * under the Node vitest project and reused by the composer. It NEVER fabricates
 * a model id: it only returns the configured default or an id the provider
 * actually reported.
 */
import type { Model } from "./types.js";

/**
 * Choose which model to preselect for a provider (D2):
 *  - the saved default model when `provider` is the default provider AND a
 *    default is configured (even before the model list has loaded, and even if
 *    the id is not in the list — the composer still shows it as selected);
 *  - otherwise the first model the provider lists, once the list has loaded;
 *  - otherwise undefined (nothing to select yet — e.g. list still loading).
 */
export function pickModelForProvider(
  provider: string | undefined,
  defaultProvider: string | undefined,
  defaultModel: string | null | undefined,
  models: Model[] | undefined,
): string | undefined {
  if (!provider) return undefined;
  if (provider === defaultProvider && defaultModel) return defaultModel;
  return models && models.length > 0 ? models[0]!.id : undefined;
}
