/**
 * server/providers/registry.ts — construct a Provider instance by name using
 * the matching entry in config.providers. The real SDK clients are created
 * lazily inside each adapter; this module just dispatches on provider type.
 */
import type { CliId, Config, ProviderConfig } from "../../shared/types.js";
import type { Provider } from "./base.js";
import type { BedrockCredentials } from "../secrets.js";
import { MockProvider } from "./mock.js";
import { BedrockProvider } from "./bedrock.js";
import { AnthropicProvider } from "./anthropic.js";
import { OpenAIProvider } from "./openai.js";
import { CliProvider } from "./cli/provider.js";
import { CLI_ADAPTERS } from "./cli/adapters.js";

/**
 * What a `type: "cli"` provider needs beyond its own config entry: the
 * Settings binary override (config.cliTools) and the chat working directory.
 * Without them the CLI is looked up on PATH and runs in the process cwd.
 */
export interface ProviderFactoryDeps {
  cliBinary?: (id: CliId) => string | undefined;
  cliCwd?: () => string;
  /**
   * The credentials stored for a Bedrock provider (pasted access keys or a
   * Bedrock API key), read live from the private secrets store. Absent or
   * returning undefined = the AWS credential chain.
   */
  bedrockCredentials?: () => BedrockCredentials | undefined;
}

/**
 * Round S2 (#5): the config entry for provider `name`, or undefined when it is
 * not configured. An OWN-key lookup (Object.hasOwn): a plain `providers[name]`
 * follows the prototype chain, so a name like "constructor" or "toString"
 * would read as a configured provider. Every "is this provider configured?"
 * check goes through here.
 */
export function providerConfigOf(cfg: Pick<Config, "providers">, name: string): ProviderConfig | undefined {
  return Object.hasOwn(cfg.providers, name) ? cfg.providers[name] : undefined;
}

export function createProvider(name: string, cfg: Config): Provider {
  const pc: ProviderConfig | undefined = providerConfigOf(cfg, name);
  if (!pc) {
    throw new Error(`unknown provider "${name}" (not in config.providers)`);
  }
  return createProviderFromConfig(pc, {
    cliBinary: (id) => cfg.cliTools[id]?.binaryPath,
    cliCwd: () => cfg.workspaceRoots[0] ?? process.cwd(),
  });
}

/** Construct a Provider directly from a provider config (no config lookup). */
export function createProviderFromConfig(pc: ProviderConfig, deps: ProviderFactoryDeps = {}): Provider {
  switch (pc.type) {
    case "bedrock":
      return new BedrockProvider(pc, undefined, deps.bedrockCredentials ? { credentials: deps.bedrockCredentials } : {});
    case "anthropic":
      return new AnthropicProvider(pc);
    case "openai-compatible":
      return new OpenAIProvider(pc);
    case "mock":
      return new MockProvider();
    case "cli": {
      const id = pc.cli;
      if (!id) throw new Error('a provider of type "cli" needs a "cli" field (claude, antigravity, codex or kiro)');
      // Two accounts for one CLI: the entry's own program / config folder win over the shared cliTools override.
      return new CliProvider(CLI_ADAPTERS[id], {
        binary: () => pc.binaryPath ?? deps.cliBinary?.(id),
        configDir: () => pc.configDir,
        cwd: deps.cliCwd ?? (() => process.cwd()),
      });
    }
    default: {
      // Exhaustiveness guard: a new provider type must be handled above.
      const _never: never = pc.type;
      throw new Error(`unhandled provider type ${String(_never)}`);
    }
  }
}

/** Resolve the provider to use for a request, honouring an override. */
export function resolveProviderName(cfg: Config, override?: string): string {
  return override ?? cfg.defaultProvider;
}
