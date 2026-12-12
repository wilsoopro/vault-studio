import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Provider } from "./providers/base.js";
import { awsStatus, chatProbe, chatProbeTimeoutMs, parseAwsProfileNames, CHAT_PROBE_PROMPT } from "./tools-status.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) fs.rmSync(tmp.pop()!, { recursive: true, force: true });
});
function dir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "vs-tools-"));
  tmp.push(d);
  return d;
}

describe("parseAwsProfileNames", () => {
  it("lists default first, then profiles sorted; skips sso-session, services and bad names", () => {
    const text = [
      "[profile zeta]",
      "region = us-west-2",
      "[sso-session corp]",
      "sso_start_url = https://example.invalid/start",
      "[default]",
      "[profile alpha]",
      "[services s3x]",
      "[profile bad name]",
      "[profile ../escape]",
      "  [ profile spaced ]  ",
      '[profile "quoted"]',
    ].join("\n");
    expect(parseAwsProfileNames(text)).toEqual(["default", "alpha", "quoted", "spaced", "zeta"]);
  });

  it("never returns any key or value from the file", () => {
    const text = "[profile p1]\naws_access_key_id = AKIAEXAMPLEEXAMPLE\naws_secret_access_key = abc\n";
    const out = parseAwsProfileNames(text);
    expect(out).toEqual(["p1"]);
    expect(JSON.stringify(out)).not.toContain("AKIA");
  });

  it("caps at 200 names", () => {
    const text = Array.from({ length: 300 }, (_, i) => `[profile p${i}]`).join("\n");
    expect(parseAwsProfileNames(text)).toHaveLength(200);
  });
});

describe("awsStatus", () => {
  it("reads only the config file named by AWS_CONFIG_FILE and reports a missing CLI", async () => {
    const d = dir();
    const cfg = path.join(d, "config");
    fs.writeFileSync(cfg, "[default]\n[profile vault-bedrock]\nregion = us-west-2\n");
    // A credentials file next to it must not be read: make it unreadable garbage.
    fs.writeFileSync(path.join(d, "credentials"), "[should-not-appear]\n");
    const s = await awsStatus({ AWS_CONFIG_FILE: cfg, PATH: d });
    expect(s.configFile).toBe("found");
    expect(s.profiles).toEqual(["default", "vault-bedrock"]);
    expect(s.profiles).not.toContain("should-not-appear");
    expect(s.cli.installed).toBe(false);
    expect(JSON.stringify(s)).not.toContain(d);
  });

  it("says missing when there is no config file", async () => {
    const d = dir();
    const s = await awsStatus({ AWS_CONFIG_FILE: path.join(d, "nope"), PATH: d });
    expect(s.configFile).toBe("missing");
    expect(s.profiles).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("detects an aws binary on PATH and reads its version", async () => {
    const d = dir();
    const bin = path.join(d, "aws");
    fs.writeFileSync(bin, "#!/bin/sh\necho 'aws-cli/2.17.0 Python/3.11.8 Linux/6 exe/x86_64'\n", { mode: 0o755 });
    const s = await awsStatus({ AWS_CONFIG_FILE: path.join(d, "none"), PATH: d });
    expect(s.cli).toEqual({ installed: true, version: "aws-cli/2.17.0" });
  });
});

function fakeProvider(events: unknown[], opts: { hang?: boolean; throws?: string } = {}): Provider & { seen: unknown[] } {
  const seen: unknown[] = [];
  return {
    name: "fake",
    seen,
    async listModels() {
      return [];
    },
    async *stream(req) {
      seen.push(req);
      if (opts.throws) throw new Error(opts.throws);
      for (const e of events) yield e as never;
      if (opts.hang) await new Promise<void>((resolve) => req.signal?.addEventListener("abort", () => resolve()));
    },
  };
}

describe("chatProbe", () => {
  it("sends one short prompt with no tools and returns the reply and usage", async () => {
    const p = fakeProvider([{ type: "text", delta: "O" }, { type: "text", delta: "K" }, { type: "token_usage", in: 12, out: 1 }]);
    const r = await chatProbe(p, "model-x");
    expect(r).toMatchObject({ ok: true, reply: "OK", usage: { in: 12, out: 1 } });
    const req = p.seen[0] as { model: string; tools?: unknown; messages: { content: string }[] };
    expect(req.model).toBe("model-x");
    expect(req.tools).toBeUndefined();
    expect(req.messages).toHaveLength(1);
    expect(req.messages[0]!.content).toBe(CHAT_PROBE_PROMPT);
  });

  it("reports a provider error event", async () => {
    const r = await chatProbe(fakeProvider([{ type: "error", message: "AccessDeniedException: no model access" }]), "m");
    expect(r.ok).toBe(false);
    expect(r.error).toContain("AccessDenied");
  });

  it("scrubs stored secret values out of an error event and a thrown error", async () => {
    const stored = ["stored-key-value-one", "stored-key-value-two"];
    const event = await chatProbe(fakeProvider([{ type: "error", message: "The key stored-key-value-one was refused" }]), "m", 45_000, stored);
    expect(event.error).toContain("was refused");
    expect(event.error).not.toContain("stored-key-value-one");
    const thrown = await chatProbe(fakeProvider([], { throws: "bad signature for stored-key-value-two" }), "m", 45_000, stored);
    expect(thrown.error).toContain("bad signature");
    expect(thrown.error).not.toContain("stored-key-value-two");
  });

  it("reports a thrown error and an empty reply", async () => {
    expect((await chatProbe(fakeProvider([], { throws: "boom" }), "m")).error).toContain("boom");
    expect((await chatProbe(fakeProvider([]), "m")).error).toContain("no text");
  });

  it("times out instead of hanging", async () => {
    const r = await chatProbe(fakeProvider([], { hang: true }), "m", 50);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("No reply within");
  });

  it("waits longer for an agent CLI (it starts a whole program) than for an API", () => {
    expect(chatProbeTimeoutMs("cli")).toBe(180_000);
    for (const t of ["bedrock", "anthropic", "openai-compatible", "mock", undefined]) expect(chatProbeTimeoutMs(t)).toBe(45_000);
  });

  it("caps the reply at 200 characters", async () => {
    const r = await chatProbe(fakeProvider([{ type: "text", delta: "x".repeat(150) }, { type: "text", delta: "y".repeat(150) }]), "m");
    expect(r.reply!.length).toBeLessThanOrEqual(200);
  });
});
