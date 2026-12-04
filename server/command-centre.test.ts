/**
 * server/command-centre.test.ts — wave 4 (#6): the Command Centre operating
 * picture.
 *
 * PARITY.md acceptance: GET /api/command-centre/snapshot lists at least the
 * today / build-loop / connectors / automations / sync domains, each with a
 * tone in {ok, warn, error, idle}; with the fixture plugin `cc-extra` in the
 * data home its card is listed too. The sync domain reads `git status` of the
 * CONFIGURED repos only, read-only (the index is not rewritten, nothing is
 * added under .git), and a repo outside the workspace roots is refused on
 * save. The summary counts (Needs action / Attention / Healthy / Domains)
 * match the cards.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startHarness, type Harness } from "./wave4-testing.js";
import { gitSync } from "./builds/testing.js";
import { parseGitStatus, summariseDomains } from "./command-centre.js";
import type { CommandCentreSnapshot } from "../shared/types.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ccExtra = fs.readFileSync(path.join(repoRoot, "e2e", "fixtures", "plugins", "cc-extra", "plugin.mjs"), "utf8");
const TONES = ["ok", "warn", "error", "idle"];

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** Every file under `dir` with its mtime, for the read-only check. */
function tree(dir: string): Record<string, number> {
  const out: Record<string, number> = {};
  const walk = (d: string): void => {
    for (const n of fs.readdirSync(d)) {
      const p = path.join(d, n);
      const st = fs.lstatSync(p);
      if (st.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = st.mtimeMs;
    }
  };
  walk(dir);
  return out;
}

describe("command centre snapshot", () => {
  it("lists the built-in domains with valid tones, plus the cc-extra plugin card (PARITY)", async () => {
    h = await startHarness("vs-cc-", { homeFiles: { "plugins/cc-extra/plugin.mjs": ccExtra } });
    const r = await h.api<CommandCentreSnapshot>("GET", "/command-centre/snapshot");
    expect(r.status).toBe(200);
    const ids = r.body.domains.map((d) => d.id);
    expect(ids).toEqual(expect.arrayContaining(["today", "build-loop", "connectors", "automations", "sync", "cc-extra"]));
    for (const d of r.body.domains) {
      expect(TONES, d.id).toContain(d.tone);
      expect(d.label.length, d.id).toBeGreaterThan(0);
      expect(typeof d.status).toBe("string");
      expect(Array.isArray(d.metrics)).toBe(true);
      expect(Array.isArray(d.actions)).toBe(true);
    }
    const extra = r.body.domains.find((d) => d.id === "cc-extra")!;
    expect(extra).toMatchObject({ tone: "warn", label: "Example companion app", source: "plugin cc-extra" });
    // The summary is the cards counted by tone.
    const count = (t: string) => r.body.domains.filter((d) => d.tone === t).length;
    expect(r.body.summary).toEqual({ errors: count("error"), attention: count("warn"), healthy: count("ok"), idle: count("idle"), domains: r.body.domains.length });
  });

  it("a plugin card may not take a built-in id (dropped and logged)", async () => {
    const clash = `export default { id: "clash", title: "Clash", commandCentreDomains() { return [{ id: "today", title: "Fake today", tone: "ok" }, { id: "clash-ok", title: "Fine", tone: "info" }]; } };`;
    h = await startHarness("vs-cc-clash-", { homeFiles: { "plugins/clash/plugin.mjs": clash } });
    const r = await h.api<CommandCentreSnapshot>("GET", "/command-centre/snapshot");
    expect(r.body.domains.filter((d) => d.id === "today")).toHaveLength(1);
    expect(r.body.domains.find((d) => d.id === "today")!.label).toBe("Today");
    // "info" from a plugin is shown as idle.
    expect(r.body.domains.find((d) => d.id === "clash-ok")!.tone).toBe("idle");
    expect(h.logs.join("\n")).toMatch(/clash.*today/);
  });

  it("sync: idle with no repos; warn when a configured repo is dirty; ok when clean; read-only", async () => {
    h = await startHarness("vs-cc-sync-");
    const idle = await h.api<CommandCentreSnapshot>("GET", "/command-centre/snapshot");
    expect(idle.body.domains.find((d) => d.id === "sync")!.tone).toBe("idle");

    expect((await h.api("POST", "/config/home", { sync: { repos: [h.fx.repo] } })).status).toBe(200);
    const before = tree(path.join(h.fx.repo, ".git"));
    const clean = await h.api<CommandCentreSnapshot>("GET", "/command-centre/snapshot");
    const cleanSync = clean.body.domains.find((d) => d.id === "sync")!;
    expect(cleanSync.tone).toBe("ok");
    expect(cleanSync.metrics).toEqual(expect.arrayContaining([expect.objectContaining({ label: "dirty", value: 0 })]));

    fs.writeFileSync(path.join(h.fx.repo, "README.md"), "# changed\n");
    fs.writeFileSync(path.join(h.fx.repo, "new.txt"), "new\n");
    const dirty = await h.api<CommandCentreSnapshot>("GET", "/command-centre/snapshot");
    const dirtySync = dirty.body.domains.find((d) => d.id === "sync")!;
    expect(dirtySync.tone).toBe("warn");
    expect(dirtySync.metrics).toEqual(expect.arrayContaining([expect.objectContaining({ label: "dirty", value: 2 })]));
    // Read-only: git status wrote nothing under .git (no index refresh, no lock files).
    expect(tree(path.join(h.fx.repo, ".git"))).toEqual(before);
  });

  it("sync: a repo outside the workspace roots is refused on save; a missing one is an error card", async () => {
    h = await startHarness("vs-cc-sync-out-");
    const out = await h.api<{ error?: string }>("POST", "/config/home", { sync: { repos: [path.dirname(h.fx.root)] } });
    expect(out.status).toBe(400);
    expect(out.body.error).toMatch(/sync\.repos/);
    expect((await h.api("POST", "/config/home", { sync: { repos: [path.join(h.fx.root, "gone")] } })).status).toBe(200);
    const r = await h.api<CommandCentreSnapshot>("GET", "/command-centre/snapshot");
    expect(r.body.domains.find((d) => d.id === "sync")!.tone).toBe("error");
  });

  it("build-loop goes to error when the kill switch is on; today is idle with no vault and no brief", async () => {
    h = await startHarness("vs-cc-kill-");
    expect((await h.api("POST", "/kill-switch", { engaged: true })).status).toBe(200);
    const r = await h.api<CommandCentreSnapshot>("GET", "/command-centre/snapshot");
    const loop = r.body.domains.find((d) => d.id === "build-loop")!;
    expect(loop.tone).toBe("error");
    expect(loop.status).toMatch(/paused/i);
    expect(r.body.domains.find((d) => d.id === "today")!.tone).toBe("idle");
    // Every action points at something that exists: a view or a saved command.
    for (const d of r.body.domains) for (const a of d.actions) expect(["view", "command"]).toContain(a.kind);
  });

  it("parseGitStatus reads branch, upstream, ahead/behind and dirty count", () => {
    expect(parseGitStatus("## main...origin/main [ahead 2, behind 1]\n M a.txt\n?? b.txt\n")).toEqual({ branch: "main", upstream: "origin/main", ahead: 2, behind: 1, dirty: 2 });
    expect(parseGitStatus("## main\n")).toEqual({ branch: "main", upstream: null, ahead: 0, behind: 0, dirty: 0 });
    expect(parseGitStatus("## No commits yet on main\n")).toMatchObject({ branch: "main", dirty: 0 });
    expect(summariseDomains([{ tone: "ok" }, { tone: "warn" }, { tone: "error" }, { tone: "idle" }, { tone: "warn" }])).toEqual({ errors: 1, attention: 2, healthy: 1, idle: 1, domains: 5 });
  });

  it("git status of a real fixture repo: ahead of its upstream is attention", async () => {
    h = await startHarness("vs-cc-ahead-");
    const remote = path.join(h.fx.root, "remote.git");
    gitSync(h.fx.root, ["init", "-q", "--bare", "remote.git"]);
    gitSync(h.fx.repo, ["remote", "add", "origin", remote]);
    gitSync(h.fx.repo, ["push", "-q", "-u", "origin", "main"]);
    fs.writeFileSync(path.join(h.fx.repo, "c.txt"), "c\n");
    gitSync(h.fx.repo, ["add", "c.txt"]);
    gitSync(h.fx.repo, ["commit", "-q", "-m", "c"]);
    expect((await h.api("POST", "/config/home", { sync: { repos: [h.fx.repo] } })).status).toBe(200);
    const r = await h.api<CommandCentreSnapshot>("GET", "/command-centre/snapshot");
    const sync = r.body.domains.find((d) => d.id === "sync")!;
    expect(sync.tone).toBe("warn");
    expect(sync.metrics).toEqual(expect.arrayContaining([expect.objectContaining({ label: "ahead", value: 1 })]));
  });
});
