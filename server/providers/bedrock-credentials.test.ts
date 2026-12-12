/**
 * server/providers/bedrock-credentials.test.ts — which sign-in the Bedrock
 * adapter builds its clients with: the AWS chain, pasted access keys, or a
 * Bedrock API key (bearer). No real client is built and nothing is sent.
 */
import { describe, expect, it } from "vitest";
import { BedrockProvider, bedrockAuthMode, buildBedrockClientConfig, credentialsStamp, type BedrockDeps } from "./bedrock.js";
import { createProviderFromConfig } from "./registry.js";
import type { ProviderConfig } from "../../shared/types.js";
import type { BedrockCredentials } from "../secrets.js";

const KEYS: BedrockCredentials = { mode: "keys", accessKeyId: "TESTKEYID0000000EXAMPLE", secretAccessKey: "test-secret-value-not-real" };
const BEARER: BedrockCredentials = { mode: "bearer", apiKey: "test-bedrock-api-key-not-real" };
const CFG: ProviderConfig = { type: "bedrock", region: "us-east-1" };

/** Resolve a client config's `credentials` (a provider function) to its value. */
async function resolved(config: ReturnType<typeof buildBedrockClientConfig>): Promise<unknown> {
  const c = config.credentials;
  return typeof c === "function" ? c() : c;
}

describe("Bedrock credential selection", () => {
  it("names the mode: nothing stored is the chain", () => {
    expect(bedrockAuthMode(undefined)).toBe("chain");
    expect(bedrockAuthMode(KEYS)).toBe("keys");
    expect(bedrockAuthMode(BEARER)).toBe("bearer");
  });

  it("chain: sets no credentials and no token, so the SDK's default chain is used", () => {
    const config = buildBedrockClientConfig(CFG);
    expect(config.region).toBe("us-east-1");
    expect(config.credentials).toBeUndefined();
    expect(config.token).toBeUndefined();
    expect(config.authSchemePreference).toBeUndefined();
  });

  it("keys: uses the pasted access keys as static credentials, ahead of a profile", async () => {
    const config = buildBedrockClientConfig({ ...CFG, profile: "some-profile" }, KEYS);
    expect(await resolved(config)).toEqual({ accessKeyId: "TESTKEYID0000000EXAMPLE", secretAccessKey: "test-secret-value-not-real" });
    expect(config.token).toBeUndefined();
    expect(config.authSchemePreference).toBeUndefined();
  });

  it("keys: carries the optional session token", async () => {
    const config = buildBedrockClientConfig(CFG, { ...KEYS, sessionToken: "test-session-token" } as BedrockCredentials);
    expect(await resolved(config)).toMatchObject({ sessionToken: "test-session-token" });
  });

  it("bearer: sends the API key as a bearer token and prefers that scheme over SigV4", () => {
    const config = buildBedrockClientConfig({ ...CFG, profile: "some-profile" }, BEARER);
    expect(config.token).toEqual({ token: "test-bedrock-api-key-not-real" });
    expect(config.authSchemePreference).toEqual(["httpBearerAuth"]);
    expect(config.credentials).toBeUndefined();
  });
});

describe("Bedrock client cache key", () => {
  it("changes with the mode and with the value, and never holds the value", () => {
    const stamps = [credentialsStamp(undefined), credentialsStamp(KEYS), credentialsStamp(BEARER), credentialsStamp({ mode: "bearer", apiKey: "another-test-key" })];
    expect(new Set(stamps).size).toBe(4);
    expect(credentialsStamp(BEARER)).toBe(credentialsStamp({ ...BEARER }));
    for (const s of stamps) {
      expect(s).not.toContain("test-secret-value-not-real");
      expect(s).not.toContain("test-bedrock-api-key-not-real");
      expect(s).not.toContain("TESTKEYID0000000EXAMPLE");
      expect(s).not.toContain("another-test-key");
    }
  });

  it("rebuilds the clients when the stored credentials change, handing them to the factory", async () => {
    let stored: BedrockCredentials | undefined;
    const built: (BedrockCredentials | undefined)[] = [];
    const control = {
      async send() {
        return { inferenceProfileSummaries: [], modelSummaries: [] };
      },
    };
    const deps = { runtime: {}, control } as unknown as BedrockDeps;
    const p = new BedrockProvider(CFG, undefined, {
      factory: (_cfg, s) => {
        built.push(s);
        return deps;
      },
      credsMtime: () => 0,
      credentials: () => stored,
    });
    await p.listModels();
    await p.listModels();
    expect(built).toEqual([undefined]);
    stored = KEYS;
    await p.listModels();
    stored = BEARER;
    await p.listModels();
    stored = undefined;
    await p.listModels();
    expect(built).toEqual([undefined, KEYS, BEARER, undefined]);
  });

  it("the registry passes its credentials reader to a Bedrock provider only", () => {
    let reads = 0;
    const reader = (): BedrockCredentials | undefined => {
      reads++;
      return undefined;
    };
    expect(createProviderFromConfig(CFG, { bedrockCredentials: reader }).name).toBe("bedrock");
    expect(createProviderFromConfig({ type: "mock" }, { bedrockCredentials: reader }).name).toBe("mock");
    // Building a provider resolves nothing: the reader runs when a client is built.
    expect(reads).toBe(0);
  });
});
