/**
 * web/src/lib/provider-drafts.ts — the provider entries Settings edits, built
 * from the public config, and the save body that changes only the default
 * provider and model (the model picker's "Use for new chats", design D15).
 * Both use the save Settings uses (POST /api/config): no API key is ever
 * sent, so every stored key is left untouched, and the fields the provider
 * form does not send (folders, YOLO times, the CLI settings) are kept by the
 * server as they are.
 */
import type { ProviderInput, PublicConfig, SaveConfigBody } from "../api/client";

/** Each provider's editable fields, as Settings > Providers shows them (no key). */
export function providerDraftsFrom(config: PublicConfig): Record<string, ProviderInput> {
  const out: Record<string, ProviderInput> = {};
  for (const [name, p] of Object.entries(config.providers)) {
    out[name] = {
      type: p.type,
      ...(p.region ? { region: p.region } : {}),
      ...(p.profile ? { profile: p.profile } : {}),
      ...(p.roleArn ? { roleArn: p.roleArn } : {}),
      ...(p.endpoint ? { endpoint: p.endpoint } : {}),
      ...(p.baseURL ? { baseURL: p.baseURL } : {}),
      ...(p.cli ? { cli: p.cli } : {}),
      ...(p.binaryPath ? { binaryPath: p.binaryPath } : {}),
      ...(p.configDir ? { configDir: p.configDir } : {}),
    };
  }
  return out;
}

/** The save that makes `provider` / `model` the default for new chats and changes nothing else. */
export function defaultModelSaveBody(config: PublicConfig, provider: string, model: string): SaveConfigBody {
  return {
    providers: providerDraftsFrom(config),
    defaultProvider: provider,
    defaultModel: model,
    approvalDefault: config.approvalDefault,
    modelPrices: config.modelPrices ?? {},
  };
}
