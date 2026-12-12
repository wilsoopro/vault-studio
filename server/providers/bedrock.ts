/**
 * server/providers/bedrock.ts — AWS Bedrock adapter (the default provider).
 *
 * Uses the Converse / ConverseStream API and the default AWS credential chain
 * (env, shared config/profile, SSO, `aws login` sessions, container/instance
 * roles). Credentials pasted into the Bedrock card come first when present:
 * access keys are used as static SigV4 credentials, and a Bedrock API key is
 * sent as a bearer token (the pinned SDK takes `token` plus
 * `authSchemePreference: ["httpBearerAuth"]` on both clients; bearer support
 * arrived in 3.840.0). Models are listed from ListInferenceProfiles +
 * ListFoundationModels.
 *
 * The SDK clients are injectable so tests can drive the adapter with a scripted
 * fake and never touch real credentials or the network.
 */
import {
  BedrockRuntimeClient,
  ConverseStreamCommand,
  type ConverseStreamCommandOutput,
  type Message,
  type ToolConfiguration,
} from "@aws-sdk/client-bedrock-runtime";
import {
  BedrockClient,
  ListFoundationModelsCommand,
  ListInferenceProfilesCommand,
  type FoundationModelSummary,
  type InferenceProfileSummary,
  type ListFoundationModelsCommandOutput,
  type ListInferenceProfilesCommandOutput,
} from "@aws-sdk/client-bedrock";
import type { Model, ProviderMessage, SseEvent } from "../../shared/types.js";
import type { Provider, StreamRequest, ToolSpec } from "./base.js";
import { toTokenUsage } from "./base.js";
import type { ProviderConfig } from "../../shared/types.js";
import type { BedrockAuthMode } from "../../shared/bedrock.js";
import type { BedrockCredentials } from "../secrets.js";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Narrow client contracts the adapter actually calls (fakes satisfy these). */
export interface BedrockRuntimeLike {
  send(cmd: ConverseStreamCommand): Promise<ConverseStreamCommandOutput>;
}
export interface BedrockControlLike {
  send(
    cmd: ListFoundationModelsCommand | ListInferenceProfilesCommand,
  ): Promise<ListFoundationModelsCommandOutput | ListInferenceProfilesCommandOutput>;
}

export interface BedrockDeps {
  runtime: BedrockRuntimeLike;
  control: BedrockControlLike;
}

/** Inference-profile pages read per listing (a bound, not an expected count). */
const MAX_PROFILE_PAGES = 10;

/** The foundation-model id at the end of a model ARN ("...:foundation-model/<id>"). */
function foundationIdOf(arn: string | undefined): string | undefined {
  const at = arn?.indexOf("foundation-model/") ?? -1;
  return arn && at >= 0 ? arn.slice(at + "foundation-model/".length) : undefined;
}

/**
 * Can chat use this foundation model? Chat streams text through
 * ConverseStream, so a model must answer in text, stream, and still be active.
 * A field Bedrock left out is not held against the model.
 * (FoundationModelSummary: docs.aws.amazon.com/bedrock/latest/APIReference/API_FoundationModelSummary.html)
 */
function chatCapable(m: FoundationModelSummary): boolean {
  if (m.outputModalities && !m.outputModalities.includes("TEXT")) return false;
  if (m.responseStreamingSupported === false) return false;
  return (m.modelLifecycle?.status ?? "ACTIVE") === "ACTIVE";
}

/**
 * The composer's Bedrock list: only models chat can use, each offered once.
 *  - An inference profile (the cross-region id) is offered unless every model
 *    behind it that this region describes cannot chat.
 *  - A foundation model is offered directly only when it takes on-demand
 *    calls and no offered profile already routes to it; a model that needs a
 *    profile is reached through that profile.
 *  - `family` is the vendor ("Anthropic", "Meta"), for grouping in the picker.
 * Profiles come first, as before: they are the ids most callers use.
 */
export function bedrockChatModels(profiles: readonly InferenceProfileSummary[], foundation: readonly FoundationModelSummary[]): Model[] {
  const byId = new Map<string, FoundationModelSummary>();
  // The id's first segment ("anthropic" in "anthropic.claude-...") names the vendor.
  const vendorOfPrefix = new Map<string, string>();
  for (const m of foundation) {
    if (!m.modelId) continue;
    byId.set(m.modelId, m);
    const prefix = m.modelId.split(".")[0];
    if (prefix && m.providerName && !vendorOfPrefix.has(prefix)) vendorOfPrefix.set(prefix, m.providerName);
  }
  const out: Model[] = [];
  const seen = new Set<string>();
  const covered = new Set<string>();
  for (const p of profiles) {
    const id = p.inferenceProfileId;
    if (!id || seen.has(id) || (p.status && p.status !== "ACTIVE")) continue;
    const behind = (p.models ?? []).map((x) => foundationIdOf(x.modelArn)).filter((x): x is string => Boolean(x));
    const known = behind.map((x) => byId.get(x)).filter((x): x is FoundationModelSummary => Boolean(x));
    if (known.length > 0 && !known.some(chatCapable)) continue;
    for (const x of behind) covered.add(x);
    const vendor = known[0]?.providerName ?? id.split(".").map((s) => vendorOfPrefix.get(s)).find(Boolean);
    seen.add(id);
    out.push({
      id,
      label: p.inferenceProfileName ?? id,
      provider: "bedrock",
      ...(p.description ? { description: p.description } : {}),
      ...(vendor ? { family: vendor } : {}),
    });
  }
  for (const m of foundation) {
    const id = m.modelId;
    if (!id || seen.has(id) || covered.has(id) || !chatCapable(m)) continue;
    if (m.inferenceTypesSupported && !m.inferenceTypesSupported.includes("ON_DEMAND")) continue;
    seen.add(id);
    out.push({ id, label: m.modelName ?? id, provider: "bedrock", ...(m.providerName ? { family: m.providerName } : {}) });
  }
  return out;
}

/** Converse content blocks the adapter emits (text, toolUse, toolResult). */
type ConverseContentBlock =
  | { text: string }
  | { toolUse: { toolUseId: string; name: string; input: Record<string, unknown> } }
  | {
      toolResult: {
        toolUseId: string;
        content: { text: string }[];
        status: "success" | "error";
      };
    };

type ConverseTurn = { role: "user" | "assistant"; content: ConverseContentBlock[] };

/**
 * Convert our role-tagged messages into Bedrock Converse message turns.
 *
 * Assistant turns carry a toolUse block per requested tool call (plus their
 * text, only when non-empty — Converse rejects a blank text ContentBlock with a
 * ValidationException). Tool-result messages become a toolResult block in a
 * user turn, keyed by the originating toolUseId. Converse also requires strict
 * user/assistant alternation, so consecutive user turns (e.g. several tool
 * results from one assistant turn) are merged into one.
 */
function toConverseMessages(messages: ProviderMessage[]): {
  system: { text: string }[];
  turns: ConverseTurn[];
} {
  const system: { text: string }[] = [];
  const turns: ConverseTurn[] = [];

  const push = (role: "user" | "assistant", content: ConverseContentBlock[]): void => {
    const prev = turns[turns.length - 1];
    if (prev && prev.role === role) {
      prev.content.push(...content);
    } else {
      turns.push({ role, content });
    }
  };

  for (const m of messages) {
    if (m.role === "system") {
      system.push({ text: m.content });
    } else if (m.role === "assistant") {
      const content: ConverseContentBlock[] = [];
      if (m.content) content.push({ text: m.content });
      for (const tc of m.toolCalls ?? []) {
        content.push({ toolUse: { toolUseId: tc.id, name: tc.name, input: tc.args } });
      }
      // An assistant turn must carry at least one block; a tool-call-only turn
      // has no text, so never fall back to an empty-text block here.
      if (content.length === 0) content.push({ text: m.content });
      push("assistant", content);
    } else if (m.role === "tool") {
      push("user", [
        {
          toolResult: {
            toolUseId: m.toolCallId ?? "",
            content: [{ text: m.content }],
            status: "success",
          },
        },
      ]);
    } else {
      push("user", [{ text: m.content }]);
    }
  }
  return { system, turns };
}

/** Build the Converse toolConfig from our ToolSpec list. */
function toToolConfig(tools: ToolSpec[] | undefined): ToolConfiguration | undefined {
  if (!tools || tools.length === 0) return undefined;
  // The SDK's ToolConfiguration union carries internal $unknown members; our
  // plain literal is structurally compatible, so cast through unknown.
  return {
    tools: tools.map((t) => ({
      toolSpec: {
        name: t.name,
        description: t.description,
        inputSchema: { json: t.inputSchema },
      },
    })),
  } as unknown as ToolConfiguration;
}

/** The subset of the Bedrock client config this adapter sets. */
type BedrockClientConfig = NonNullable<ConstructorParameters<typeof BedrockClient>[0]>;
type AwsCredentials = {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  expiration?: Date;
};

/**
 * Build a credentials provider for an optional named profile and/or an optional
 * cross-account role ARN. Returns undefined when neither is set, so the client
 * uses the SDK's own default credential chain unchanged.
 *
 * The AWS credential-provider / STS modules are loaded with a dynamic import on
 * first use: they ship transitively with the Bedrock SDK (so they are always
 * installed) but are not needed when a profile/role is not configured, and they
 * are never reached by tests (which inject fake SDK clients). Resolution is
 * lazy, so merely constructing the provider requires no credentials.
 */
function makeCredentialsProvider(
  cfg: ProviderConfig,
  stored?: Extract<BedrockCredentials, { mode: "keys" }>,
): (() => Promise<AwsCredentials>) | undefined {
  if (!stored && !cfg.profile && !cfg.roleArn) return undefined;
  return async (): Promise<AwsCredentials> => {
    // Base credentials: pasted access keys, else a named profile, else the default node chain.
    let base: () => Promise<AwsCredentials>;
    if (stored) {
      const fixed: AwsCredentials = {
        accessKeyId: stored.accessKeyId,
        secretAccessKey: stored.secretAccessKey,
        ...(stored.sessionToken ? { sessionToken: stored.sessionToken } : {}),
      };
      base = () => Promise.resolve(fixed);
    } else if (cfg.profile) {
      const { fromIni } = await import("@aws-sdk/credential-provider-ini");
      // ignoreCache busts @smithy/shared-ini-file-loader's process-wide parsed
      // -file cache, so a profile whose session credentials were re-vended
      // (~hourly) is read FRESH from disk rather than from the stale first read
      // that otherwise persists until the server restarts (D1).
      base = fromIni({ profile: cfg.profile, ignoreCache: true });
    } else {
      const { defaultProvider } = await import("@aws-sdk/credential-provider-node");
      base = defaultProvider();
    }
    if (!cfg.roleArn) return base();

    // Assume the cross-account role using the base credentials.
    const { STSClient, AssumeRoleCommand } = await import("@aws-sdk/client-sts");
    const sts = new STSClient({ ...(cfg.region ? { region: cfg.region } : {}), credentials: base });
    const res = await sts.send(
      new AssumeRoleCommand({ RoleArn: cfg.roleArn, RoleSessionName: "vault-studio" }),
    );
    const c = res.Credentials;
    if (!c?.AccessKeyId || !c.SecretAccessKey) {
      throw new Error(`AssumeRole(${cfg.roleArn}) returned no credentials`);
    }
    return {
      accessKeyId: c.AccessKeyId,
      secretAccessKey: c.SecretAccessKey,
      ...(c.SessionToken ? { sessionToken: c.SessionToken } : {}),
      ...(c.Expiration ? { expiration: c.Expiration } : {}),
    };
  };
}

/** Which sign-in a set of stored credentials selects (none stored = the AWS chain). */
export function bedrockAuthMode(stored: BedrockCredentials | undefined): BedrockAuthMode {
  return stored?.mode ?? "chain";
}

/**
 * Assemble the Bedrock client config from a provider config and the
 * credentials stored for it, in this order:
 *  1. a stored Bedrock API key: bearer token, no SigV4 credentials at all;
 *  2. stored access keys: static credentials (then AssumeRole, if a role is set);
 *  3. neither: the profile / role / default chain, as before.
 */
export function buildBedrockClientConfig(cfg: ProviderConfig, stored?: BedrockCredentials): BedrockClientConfig {
  const clientConfig: BedrockClientConfig = {};
  if (cfg.region) clientConfig.region = cfg.region;
  if (cfg.endpoint) clientConfig.endpoint = cfg.endpoint;
  if (stored?.mode === "bearer") {
    clientConfig.token = { token: stored.apiKey };
    // Without this preference SigV4 is listed first and wins.
    clientConfig.authSchemePreference = ["httpBearerAuth"];
    return clientConfig;
  }
  const credentials = makeCredentialsProvider(cfg, stored?.mode === "keys" ? stored : undefined);
  if (credentials) clientConfig.credentials = credentials;
  return clientConfig;
}

/** Per-process key for credentialsStamp(): the stamp is useless outside this process. */
const STAMP_KEY = crypto.randomBytes(32);

/**
 * A short stamp that changes when the stored credentials change, for the
 * client cache key. It names the mode and a keyed hash of the values, never
 * the values themselves.
 */
export function credentialsStamp(stored: BedrockCredentials | undefined): string {
  if (!stored) return "chain";
  const material = stored.mode === "bearer" ? [stored.apiKey] : [stored.accessKeyId, stored.secretAccessKey, stored.sessionToken ?? ""];
  const mac = crypto.createHmac("sha256", STAMP_KEY).update(material.join("\u0000")).digest("hex").slice(0, 16);
  return `${stored.mode}:${mac}`;
}

/** Default: rebuild the clients (and re-resolve credentials) at least this often. */
const DEFAULT_CRED_TTL_MS = 5 * 60 * 1000;

/**
 * Hooks that make credential/client refresh testable (D1). Tests inject a fake
 * factory (so no real AWS clients or credentials are built), a mutable mtime
 * reader, a controllable clock, and a short TTL. In production all default to
 * the real implementations below.
 */
export interface BedrockRefreshOptions {
  /** Build a fresh clients bundle (re-resolving credentials). */
  factory?: (cfg: ProviderConfig, stored?: BedrockCredentials) => BedrockDeps;
  /**
   * The credentials stored for this provider (the private secrets store), read
   * on every call so a paste, replace or remove in the card applies at once.
   */
  credentials?: () => BedrockCredentials | undefined;
  /** Newest mtime (ms) of the shared credentials/config files, or 0 if none. */
  credsMtime?: () => number;
  /** Clock, for TTL comparisons. */
  now?: () => number;
  /** Max client age (ms) before a forced rebuild. */
  ttlMs?: number;
}

/** The real client factory: construct live Bedrock runtime + control clients. */
function defaultClientFactory(cfg: ProviderConfig, stored?: BedrockCredentials): BedrockDeps {
  const clientConfig = buildBedrockClientConfig(cfg, stored);
  return {
    runtime: new BedrockRuntimeClient(clientConfig),
    control: new BedrockClient(clientConfig),
  };
}

/**
 * Newest mtime (ms) of the AWS shared credentials and config files, honouring
 * AWS_SHARED_CREDENTIALS_FILE / AWS_CONFIG_FILE (and the standard ~/.aws
 * defaults). Returns 0 when neither file exists, which disables mtime-based
 * refresh and leaves the TTL as the only trigger.
 */
function defaultCredsMtime(): number {
  const files = [
    process.env.AWS_SHARED_CREDENTIALS_FILE || path.join(os.homedir(), ".aws", "credentials"),
    process.env.AWS_CONFIG_FILE || path.join(os.homedir(), ".aws", "config"),
  ];
  let newest = 0;
  for (const f of files) {
    try {
      newest = Math.max(newest, fs.statSync(f).mtimeMs);
    } catch {
      /* missing file — ignore */
    }
  }
  return newest;
}

/**
 * Auth-class errors that warrant dropping the cached credentials and retrying:
 * an expired session token, an unrecognised/invalid client token, or an
 * AccessDenied specifically caused by a too-narrow session policy (re-vending
 * can widen it). Matched on the error name AND message so both the SDK's typed
 * exceptions and raw service messages are caught (D1).
 */
export function isAuthRefreshableError(err: unknown): boolean {
  const e = err as { name?: string; message?: string; __type?: string; Code?: string } | undefined;
  const hay = `${e?.name ?? ""} ${e?.__type ?? ""} ${e?.Code ?? ""} ${e?.message ?? ""}`;
  if (/ExpiredTokenException|ExpiredToken|UnrecognizedClientException|InvalidClientTokenId/i.test(hay)) {
    return true;
  }
  if (/security token included in the request is expired/i.test(hay)) return true;
  if (/AccessDenied/i.test(hay) && /no session policy/i.test(hay)) return true;
  return false;
}

/**
 * Surface a clear error when a request still fails after a credential refresh.
 * A persistent auth error is wrapped with guidance (the original message is
 * preserved, so the service's own text — e.g. "no session policy allows …" —
 * still reaches the UI); any other error is returned unchanged so the clean
 * AWS message is not masked.
 */
function asClearBedrockError(err: unknown): Error {
  const e = err instanceof Error ? err : new Error(String(err));
  if (isAuthRefreshableError(e)) {
    // The service's own error rides along as `cause`, so the test route can
    // still tell an expired sign-in from keys AWS does not recognise.
    return new Error(
      `Bedrock credentials were refreshed but the request still failed — the profile/role credentials appear expired or lack permission. ${e.message}`,
      { cause: e },
    );
  }
  return e;
}

export class BedrockProvider implements Provider {
  readonly name = "bedrock";
  private cfg: ProviderConfig;
  private factory: (cfg: ProviderConfig, stored?: BedrockCredentials) => BedrockDeps;
  private readStored: () => BedrockCredentials | undefined;
  private readMtime: () => number;
  private now: () => number;
  private ttlMs: number;
  /** Cached clients plus the inputs that justify reusing them (D1). */
  private cached?: { deps: BedrockDeps; builtAt: number; mtime: number; sig: string };

  constructor(
    cfg: ProviderConfig = { type: "bedrock" },
    deps?: BedrockDeps,
    refresh: BedrockRefreshOptions = {},
  ) {
    this.cfg = cfg;
    this.now = refresh.now ?? Date.now;
    this.readStored = refresh.credentials ?? (() => undefined);
    if (deps) {
      // Injected (test/legacy) clients: use them directly. No file watching or
      // TTL expiry — the caller owns the (fake) clients. A refresh.factory can
      // still override this to drive the D1 rebuild/retry paths with fakes.
      this.factory = refresh.factory ?? (() => deps);
      this.readMtime = refresh.credsMtime ?? (() => 0);
      this.ttlMs = refresh.ttlMs ?? Number.POSITIVE_INFINITY;
    } else {
      // Real clients: credentials are re-resolved on a credentials-file mtime
      // change or after the TTL, whichever comes first (D1).
      this.factory = refresh.factory ?? defaultClientFactory;
      this.readMtime = refresh.credsMtime ?? defaultCredsMtime;
      this.ttlMs = refresh.ttlMs ?? DEFAULT_CRED_TTL_MS;
    }
  }

  /**
   * Signature of the credential-relevant settings (region/profile/role/endpoint)
   * plus the stored-credentials stamp: the sign-in mode and a keyed hash, so a
   * pasted or removed key rebuilds the clients without the key sitting in the
   * cache key.
   */
  private configSig(stored: BedrockCredentials | undefined): string {
    const c = this.cfg;
    return JSON.stringify([c.region ?? "", c.profile ?? "", c.roleArn ?? "", c.endpoint ?? "", credentialsStamp(stored)]);
  }

  /**
   * Return the cached clients, rebuilding them when the cache is stale. Stale =
   * never built, OR the Bedrock settings changed (region/profile/role/endpoint
   * — so a Settings edit rebuilds the client, D1(c)), OR the shared credentials/
   * config file mtime moved (re-vended creds), OR the TTL elapsed. A rebuild
   * re-resolves credentials (fromIni ignoreCache), honouring any SDK expiration,
   * so a refresh never needs a server restart.
   */
  private clients(): BedrockDeps {
    const now = this.now();
    const mtime = this.readMtime();
    const stored = this.readStored();
    const sig = this.configSig(stored);
    const c = this.cached;
    const stale =
      !c ||
      c.sig !== sig ||
      (mtime > 0 && mtime !== c.mtime) ||
      (Number.isFinite(this.ttlMs) && now - c.builtAt >= this.ttlMs);
    if (stale) {
      this.cached = { deps: this.factory(this.cfg, stored), builtAt: now, mtime, sig };
    }
    return this.cached!.deps;
  }

  /** Drop the cached clients/credentials so the next call rebuilds them (D1 retry). */
  private invalidate(): void {
    this.cached = undefined;
  }

  /**
   * Run a non-streaming call, retrying ONCE on an auth-class error: drop the
   * cached client, re-resolve credentials and try again (D1). A clear error is
   * surfaced if the retry still fails.
   */
  private async withAuthRetry<T>(op: (deps: BedrockDeps) => Promise<T>): Promise<T> {
    try {
      return await op(this.clients());
    } catch (err) {
      if (isAuthRefreshableError(err)) {
        this.invalidate();
        try {
          return await op(this.clients());
        } catch (err2) {
          throw asClearBedrockError(err2);
        }
      }
      throw err;
    }
  }

  async listModels(): Promise<Model[]> {
    return this.withAuthRetry((deps) => this.listModelsOnce(deps));
  }

  private async listModelsOnce(deps: BedrockDeps): Promise<Model[]> {
    // Every page of inference profiles (a region can hold more than one page).
    const profiles: InferenceProfileSummary[] = [];
    let nextToken: string | undefined;
    for (let page = 0; page < MAX_PROFILE_PAGES; page++) {
      const out = (await deps.control.send(
        new ListInferenceProfilesCommand(nextToken ? { nextToken } : {}),
      )) as ListInferenceProfilesCommandOutput;
      profiles.push(...(out.inferenceProfileSummaries ?? []));
      nextToken = out.nextToken;
      if (!nextToken) break;
    }
    const foundation = (await deps.control.send(
      new ListFoundationModelsCommand({}),
    )) as ListFoundationModelsCommandOutput;
    return bedrockChatModels(profiles, foundation.modelSummaries ?? []);
  }

  async *stream(req: StreamRequest): AsyncIterable<SseEvent> {
    const { system, turns } = toConverseMessages(req.messages);
    // Retry the turn at most once, and ONLY while no model output has been
    // streamed to the caller yet — retrying after text/tool output would
    // duplicate it. An auth-class failure drops the cached credentials and
    // re-resolves them before the retry (D1).
    let attempt = 0;
    for (;;) {
      // Reset per-attempt: nothing has been emitted on this (re)try.
      let streamedOutput = false;
      try {
        const { runtime } = this.clients();
        const out = await runtime.send(
          new ConverseStreamCommand({
            modelId: req.model,
            // Our literal content blocks (text/toolUse/toolResult) are structurally
            // the Converse ContentBlock shapes; cast through unknown as the SDK's
            // union carries internal $unknown members (same as toToolConfig).
            messages: turns as unknown as Message[],
            system: system.length > 0 ? system : undefined,
            ...(req.maxTokens ? { inferenceConfig: { maxTokens: req.maxTokens } } : {}),
            toolConfig: toToolConfig(req.tools),
          }),
        );
        if (!out.stream) return;

        // Accumulate a streaming tool_use block across contentBlockDelta frames.
        let toolId = "";
        let toolName = "";
        let toolInput = "";

        for await (const event of out.stream) {
          if (req.signal?.aborted) return;

          const start = event.contentBlockStart?.start?.toolUse;
          if (start) {
            toolId = start.toolUseId ?? "";
            toolName = start.name ?? "";
            toolInput = "";
          }

          const delta = event.contentBlockDelta?.delta;
          if (delta?.text) {
            streamedOutput = true;
            yield { type: "text", delta: delta.text };
          }
          if (delta?.toolUse?.input) {
            toolInput += delta.toolUse.input;
          }

          if (event.contentBlockStop && toolName) {
            let args: Record<string, unknown> = {};
            try {
              args = toolInput ? (JSON.parse(toolInput) as Record<string, unknown>) : {};
            } catch {
              args = {};
            }
            streamedOutput = true;
            yield { type: "tool_call", id: toolId || `bedrock-${toolName}`, name: toolName, args };
            toolName = "";
            toolInput = "";
          }

          // Usage normalised in one place (D3) so a Bedrock reply shows the same
          // token chip as every other provider.
          const usage = toTokenUsage(event.metadata?.usage);
          if (usage) {
            yield { type: "token_usage", in: usage.in, out: usage.out };
          }
        }
        return;
      } catch (err) {
        if (attempt === 0 && !streamedOutput && isAuthRefreshableError(err)) {
          attempt++;
          this.invalidate();
          continue;
        }
        throw asClearBedrockError(err);
      }
    }
  }
}
