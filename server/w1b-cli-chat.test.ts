/**
 * server/w1b-cli-chat.test.ts — W1-B through the real app (createApp): the
 * Settings > Agent CLIs "Use for chat" toggle adds a `cli` provider that GET
 * /api/providers and GET /api/models see at once (no restart), lands in
 * config.json with its `managed` marker and no API key, survives a provider
 * form save that does not carry the marker, and is removed again by the toggle.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { startHarness, type Harness } from "./wave4-testing.js";

let h: Harness;
beforeAll(async () => {
  h = await startHarness("vs-w1b-chat-", { config: { providers: { mock: { type: "mock" }, keyed: { type: "anthropic", apiKey: "sk-test-not-real-0001" } } } });
});
afterAll(async () => h.close());

const onDisk = () => JSON.parse(fs.readFileSync(path.join(h.home, "config.json"), "utf8")) as { providers: Record<string, Record<string, unknown>> };

describe("W1-B: the chat toggle drives the provider list live", () => {
  it("on: /api/providers and /api/models?provider=kiro see it without a restart; config.json has the marker and no key", async () => {
    const r = await h.api("POST", "/cli/kiro", { chatEnabled: true });
    expect(r.status).toBe(200);
    const providers = await h.api<{ providers: string[] }>("GET", "/providers");
    expect(providers.body.providers).toContain("kiro");
    const models = await h.api<{ models: { id: string }[] }>("GET", "/models?provider=kiro");
    expect(models.status).toBe(200);
    expect(models.body.models.map((m) => m.id)).toEqual(["default"]);
    const disk = onDisk();
    expect(disk.providers.kiro).toEqual({ type: "cli", cli: "kiro", managed: "cli-toggle" });
    expect(JSON.stringify(disk)).not.toContain("sk-test-not-real-0001");
    const pub = await h.api<{ providers: Record<string, { managed?: string }> }>("GET", "/config");
    expect(pub.body.providers.kiro!.managed).toBe("cli-toggle");
  });

  it("a provider form save without the marker keeps it, so the toggle can still remove the entry", async () => {
    const save = await h.api("POST", "/config", {
      providers: { mock: { type: "mock" }, keyed: { type: "anthropic" }, kiro: { type: "cli", cli: "kiro" } },
      defaultProvider: "mock",
    });
    expect(save.status).toBe(200);
    expect(onDisk().providers.kiro).toEqual({ type: "cli", cli: "kiro", managed: "cli-toggle" });
    const off = await h.api("POST", "/cli/kiro", { chatEnabled: false });
    expect(off.status).toBe(200);
    expect((await h.api<{ providers: string[] }>("GET", "/providers")).body.providers).not.toContain("kiro");
    expect(onDisk().providers.kiro).toBeUndefined();
    // The stored key was untouched by either write.
    expect(onDisk().providers.keyed).toEqual({ type: "anthropic" });
  });
});
