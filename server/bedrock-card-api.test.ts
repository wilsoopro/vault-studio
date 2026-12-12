/**
 * server/bedrock-card-api.test.ts — the AWS Bedrock sign-in card's server
 * half: pasted access keys / a Bedrock API key go to the secrets store only,
 * every response is masked down to a mode word, the test route answers a
 * failure code, and the adapter is handed the stored credentials.
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp, type CreateAppOptions } from "./index.js";
import { studioPaths } from "./config.js";
import {
  bedrockCredentialsProblem,
  bedrockSecretValues,
  parseBedrockCredentials,
  readSecrets,
  setProviderApiKey,
  setProviderBedrockCredentials,
  setSecretRefs,
  readSecretRefs,
  type BedrockCredentials,
} from "./secrets.js";
import { ConfigSchema } from "../shared/types.js";
import type { Provider } from "./providers/base.js";

const KEY_ID = "TESTKEYID0000000EXAMPLE";
const SECRET = "test-secret-value-not-real";
const SESSION = "test-session-token-not-real";
const API_KEY = "test-bedrock-api-key-not-real";
const SECRET_VALUES = [KEY_ID, SECRET, SESSION, API_KEY];

interface Running {
  base: string;
  token: string;
  home: string;
  root: string;
  server: Server;
}
const running: Running[] = [];

async function startApp(extra: Partial<CreateAppOptions> = {}): Promise<Running> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-bedrock-card-home-"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-bedrock-card-root-"));
  const config = ConfigSchema.parse({
    workspaceRoots: [root],
    providers: { bedrock: { type: "bedrock", region: "us-east-1" }, mock: { type: "mock" } },
    defaultProvider: "mock",
  });
  const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, ...extra });
  const server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const r: Running = { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: ctx.token, home, root, server };
  running.push(r);
  return r;
}

afterEach(async () => {
  while (running.length) {
    const r = running.pop()!;
    await new Promise<void>((resolve) => r.server.close(() => resolve()));
    fs.rmSync(r.home, { recursive: true, force: true });
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

async function call(r: Running, method: string, url: string, body?: unknown): Promise<{ status: number; text: string; json: Record<string, unknown> }> {
  const res = await fetch(`${r.base}${url}`, {
    method,
    headers: { "x-vault-token": r.token, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) as Record<string, unknown> };
}

const authOf = (json: Record<string, unknown>): unknown =>
  ((json["config"] ?? json) as { providers: Record<string, { bedrockAuth?: string }> }).providers["bedrock"]?.bedrockAuth;

function expectNoSecret(text: string): void {
  for (const v of SECRET_VALUES) expect(text).not.toContain(v);
}

describe("Bedrock credentials in the secrets store", () => {
  let dir: string;
  const file = (): string => path.join(dir, "secrets.json");
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fresh = (): void => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-bedrock-secrets-"));
  };

  it("stores keys or a bearer key per provider, mode 0600, beside an API key and the refs", () => {
    fresh();
    setProviderApiKey(file(), "bedrock", "other-key");
    setSecretRefs(file(), { "secret://x/y": "ref-value" });
    setProviderBedrockCredentials(file(), "bedrock", { mode: "keys", accessKeyId: KEY_ID, secretAccessKey: SECRET, sessionToken: SESSION });
    expect(readSecrets(file())["bedrock"]).toEqual({
      apiKey: "other-key",
      bedrock: { mode: "keys", accessKeyId: KEY_ID, secretAccessKey: SECRET, sessionToken: SESSION },
    });
    expect(readSecretRefs(file())).toEqual({ "secret://x/y": "ref-value" });
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);

    setProviderBedrockCredentials(file(), "bedrock", { mode: "bearer", apiKey: API_KEY });
    expect(readSecrets(file())["bedrock"]?.bedrock).toEqual({ mode: "bearer", apiKey: API_KEY });
  });

  it("clearing the API key keeps the Bedrock credentials, and the other way round", () => {
    fresh();
    setProviderApiKey(file(), "bedrock", "other-key");
    setProviderBedrockCredentials(file(), "bedrock", { mode: "bearer", apiKey: API_KEY });
    setProviderApiKey(file(), "bedrock", undefined);
    expect(readSecrets(file())["bedrock"]).toEqual({ bedrock: { mode: "bearer", apiKey: API_KEY } });
    setProviderApiKey(file(), "bedrock", "other-key");
    setProviderBedrockCredentials(file(), "bedrock", undefined);
    expect(readSecrets(file())["bedrock"]).toEqual({ apiKey: "other-key" });
    setProviderApiKey(file(), "bedrock", undefined);
    expect(readSecrets(file())["bedrock"]).toBeUndefined();
  });

  it("never uses a half-filled entry", () => {
    expect(parseBedrockCredentials({ mode: "keys", accessKeyId: KEY_ID })).toBeUndefined();
    expect(parseBedrockCredentials({ mode: "keys", accessKeyId: KEY_ID, secretAccessKey: "" })).toBeUndefined();
    expect(parseBedrockCredentials({ mode: "bearer" })).toBeUndefined();
    expect(parseBedrockCredentials({ mode: "other", apiKey: API_KEY })).toBeUndefined();
    expect(parseBedrockCredentials("x")).toBeUndefined();
  });

  it("refuses a bad paste by naming the field, never the value", () => {
    const bad: BedrockCredentials[] = [
      { mode: "keys", accessKeyId: "lower-case-id", secretAccessKey: SECRET },
      { mode: "keys", accessKeyId: KEY_ID, secretAccessKey: `${SECRET} extra` },
      { mode: "bearer", apiKey: `${API_KEY}\n${API_KEY}` },
      { mode: "bearer", apiKey: "k".repeat(9000) },
    ];
    for (const c of bad) {
      const problem = bedrockCredentialsProblem(c);
      expect(problem).toBeTruthy();
      expectNoSecret(problem!);
    }
    expect(bedrockCredentialsProblem({ mode: "keys", accessKeyId: KEY_ID, secretAccessKey: SECRET })).toBeUndefined();
    expect(bedrockCredentialsProblem({ mode: "bearer", apiKey: API_KEY })).toBeUndefined();
  });

  it("lists every secret value of an entry, for log scrubbing", () => {
    expect(bedrockSecretValues(undefined)).toEqual([]);
    expect(bedrockSecretValues({ mode: "bearer", apiKey: API_KEY })).toEqual([API_KEY]);
    expect(bedrockSecretValues({ mode: "keys", accessKeyId: KEY_ID, secretAccessKey: SECRET, sessionToken: SESSION })).toEqual([KEY_ID, SECRET, SESSION]);
  });
});

describe("Bedrock card API", () => {
  it("reports the chain until credentials are saved", async () => {
    const r = await startApp();
    const cfg = await call(r, "GET", "/api/config");
    expect(authOf(cfg.json)).toBe("chain");
    expect((cfg.json["providers"] as Record<string, { bedrockAuth?: string }>)["mock"]?.bedrockAuth).toBeUndefined();
  });

  it("saves access keys to the secrets store only and answers with the mode word", async () => {
    const r = await startApp();
    const put = await call(r, "PUT", "/api/providers/bedrock/bedrock-credentials", {
      mode: "keys",
      accessKeyId: `  ${KEY_ID} `,
      secretAccessKey: SECRET,
      sessionToken: SESSION,
    });
    expect(put.status).toBe(200);
    expect(authOf(put.json)).toBe("keys");
    expectNoSecret(put.text);
    const paths = studioPaths(r.home);
    // Pasted values are trimmed, then stored as given.
    expect(readSecrets(paths.secretsJson)["bedrock"]?.bedrock).toEqual({ mode: "keys", accessKeyId: KEY_ID, secretAccessKey: SECRET, sessionToken: SESSION });
    const cfg = await call(r, "GET", "/api/config");
    expect(authOf(cfg.json)).toBe("keys");
    expectNoSecret(cfg.text);
    if (fs.existsSync(paths.configJson)) expectNoSecret(fs.readFileSync(paths.configJson, "utf8"));
  });

  it("keeps the credentials through a settings save and never writes them to config.json", async () => {
    const r = await startApp();
    await call(r, "PUT", "/api/providers/bedrock/bedrock-credentials", { mode: "bearer", apiKey: API_KEY });
    const saved = await call(r, "POST", "/api/config", {
      providers: { bedrock: { type: "bedrock", region: "eu-west-1" }, mock: { type: "mock" } },
      defaultProvider: "mock",
      approvalDefault: "ask",
    });
    expect(saved.status).toBe(200);
    expect(authOf(saved.json)).toBe("bearer");
    expectNoSecret(saved.text);
    const paths = studioPaths(r.home);
    expectNoSecret(fs.readFileSync(paths.configJson, "utf8"));
    expect(readSecrets(paths.secretsJson)["bedrock"]?.bedrock).toEqual({ mode: "bearer", apiKey: API_KEY });
  });

  it("removes them again, and drops them with a removed provider", async () => {
    const r = await startApp();
    const paths = studioPaths(r.home);
    await call(r, "PUT", "/api/providers/bedrock/bedrock-credentials", { mode: "bearer", apiKey: API_KEY });
    const del = await call(r, "DELETE", "/api/providers/bedrock/bedrock-credentials");
    expect(authOf(del.json)).toBe("chain");
    expect(readSecrets(paths.secretsJson)["bedrock"]).toBeUndefined();

    await call(r, "PUT", "/api/providers/bedrock/bedrock-credentials", { mode: "bearer", apiKey: API_KEY });
    await call(r, "POST", "/api/config", { providers: { mock: { type: "mock" } }, defaultProvider: "mock", approvalDefault: "ask" });
    expect(readSecrets(paths.secretsJson)["bedrock"]).toBeUndefined();
  });

  it("refuses a half-filled paste, a bad paste and a provider that is not Bedrock, without echoing a value", async () => {
    const r = await startApp();
    const half = await call(r, "PUT", "/api/providers/bedrock/bedrock-credentials", { mode: "keys", accessKeyId: KEY_ID });
    const bad = await call(r, "PUT", "/api/providers/bedrock/bedrock-credentials", { mode: "keys", accessKeyId: KEY_ID, secretAccessKey: `${SECRET} ${SECRET}` });
    const wrong = await call(r, "PUT", "/api/providers/mock/bedrock-credentials", { mode: "bearer", apiKey: API_KEY });
    const none = await call(r, "DELETE", "/api/providers/nope/bedrock-credentials");
    for (const res of [half, bad, wrong, none]) {
      expect(res.status).toBe(400);
      expectNoSecret(res.text);
    }
    expect(readSecrets(studioPaths(r.home).secretsJson)).toEqual({});
  });

  it("answers a failed Bedrock test with a code, and other providers without one", async () => {
    const failing: Provider = {
      name: "failing",
      async listModels() {
        throw Object.assign(new Error("Could not load credentials from any providers"), { name: "CredentialsProviderError" });
      },
      // eslint-disable-next-line require-yield
      async *stream() {
        throw new Error("not used");
      },
    };
    const r = await startApp({ providerFactory: () => failing });
    const bedrock = await call(r, "POST", "/api/providers/test", { name: "bedrock" });
    expect(bedrock.json).toMatchObject({ ok: false, code: "no-credentials" });
    const mock = await call(r, "POST", "/api/providers/test", { name: "mock" });
    expect(mock.json["ok"]).toBe(false);
    expect(mock.json["code"]).toBeUndefined();
  });

  it("scrubs a stored key out of a failed test's message", async () => {
    const quoting: Provider = {
      name: "quoting",
      async listModels() {
        throw Object.assign(new Error(`The access key ${KEY_ID} signed with ${SECRET} is not valid.`), { name: "UnrecognizedClientException" });
      },
      // eslint-disable-next-line require-yield
      async *stream() {
        throw new Error("not used");
      },
    };
    const r = await startApp({ providerFactory: () => quoting });
    await call(r, "PUT", "/api/providers/bedrock/bedrock-credentials", { mode: "keys", accessKeyId: KEY_ID, secretAccessKey: SECRET });
    const res = await call(r, "POST", "/api/providers/test", { name: "bedrock" });
    expect(res.json).toMatchObject({ ok: false, code: "unrecognized" });
    expect(String(res.json["error"])).toContain("is not valid");
    expectNoSecret(res.text);
  });
});
