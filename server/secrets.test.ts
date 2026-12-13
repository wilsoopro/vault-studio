import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readSecrets, writeSecrets, setProviderApiKey, SECRET_MASK } from "./secrets.js";
import { writeConfigAtomic, loadConfig, studioPaths } from "./config.js";
import { ConfigSchema } from "../shared/types.js";

let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-secrets-"));
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe("secret store", () => {
  it("returns {} when secrets.json is absent", () => {
    expect(readSecrets(path.join(home, "secrets.json"))).toEqual({});
  });

  it("round-trips a secret and writes the file mode 0600", () => {
    const file = path.join(home, "secrets.json");
    writeSecrets(file, { anthropic: { apiKey: "sk-test-123" } });
    expect(readSecrets(file)).toEqual({ anthropic: { apiKey: "sk-test-123" } });
    const mode = fs.statSync(file).mode & 0o777;
    if (process.platform !== "win32") expect(mode).toBe(0o600); // NTFS has no POSIX mode bits
  });

  it("setProviderApiKey sets, replaces, and clears a key", () => {
    const file = path.join(home, "secrets.json");
    setProviderApiKey(file, "openai", "key-1");
    expect(readSecrets(file).openai?.apiKey).toBe("key-1");
    setProviderApiKey(file, "openai", "key-2");
    expect(readSecrets(file).openai?.apiKey).toBe("key-2");
    setProviderApiKey(file, "openai", undefined);
    expect(readSecrets(file).openai).toBeUndefined();
  });

  it("writes atomically (no .tmp file left behind) and keeps mode 0600 after rewrite", () => {
    const file = path.join(home, "secrets.json");
    setProviderApiKey(file, "a", "1");
    setProviderApiKey(file, "b", "2");
    const stray = fs.readdirSync(home).filter((f) => f.includes(".tmp"));
    expect(stray).toEqual([]);
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600); // NTFS has no POSIX mode bits
  });

  it("tolerates a corrupt secrets file (returns {})", () => {
    const file = path.join(home, "secrets.json");
    fs.writeFileSync(file, "{ not json");
    expect(readSecrets(file)).toEqual({});
  });

  it("SECRET_MASK is a distinctive sentinel, not a plausible real key", () => {
    expect(SECRET_MASK).toMatch(/^__/);
  });
});

describe("atomic config writer", () => {
  it("validates before writing and persists a normalised config", () => {
    const paths = studioPaths(home);
    const cfg = ConfigSchema.parse({
      providers: { mock: { type: "mock" } },
      defaultProvider: "mock",
    });
    const persisted = writeConfigAtomic(paths.configJson, cfg);
    expect(persisted.defaultProvider).toBe("mock");
    // Reloading from disk yields the same providers (no example file involved).
    const reloaded = loadConfig({ home, examplePath: path.join(home, "no-example.json") });
    expect(reloaded.defaultProvider).toBe("mock");
    expect(Object.keys(reloaded.providers)).toContain("mock");
  });

  it("rejects an invalid config without touching disk", () => {
    const paths = studioPaths(home);
    expect(() =>
      // bad approvalDefault value
      writeConfigAtomic(paths.configJson, { approvalDefault: "bogus" } as never),
    ).toThrow();
    expect(fs.existsSync(paths.configJson)).toBe(false);
  });

  it("leaves no .tmp file behind", () => {
    const paths = studioPaths(home);
    writeConfigAtomic(paths.configJson, ConfigSchema.parse({ providers: {}, defaultProvider: "mock" }));
    expect(fs.readdirSync(home).filter((f) => f.includes(".tmp"))).toEqual([]);
  });
});
