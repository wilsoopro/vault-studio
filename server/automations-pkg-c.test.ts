/**
 * server/automations-pkg-c.test.ts — edition 3 (package C): the PC
 * automations and service tiles.
 *
 *  - The repo examples (catalog/services/*.example.json) load through the
 *    REAL parsers (createServices / createCommands load(), on a temp copy, and
 *    the /api routes of an app whose temp data home was seeded with copies)
 *    with no invalid entry, and keep their Windows-only gating. No test reads
 *    the developer's own data home (server/leak-scan.test.ts guards that).
 *  - Platform gating by host OS: a win32 entry (launcher OR probe-only) is
 *    platformBlocked on linux and not on win32; /api/services and
 *    /api/commands report hostPlatform; quickLaunch reaches the view.
 *  - The Command Centre's services card counts online / offline / other-OS,
 *    names at most five tiles, links to Services; the jarvis slot renders
 *    only when deps.jarvisSummary is supplied, and a throwing summary is an
 *    error card, not a failed snapshot.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigSchema, type CommandCentreSnapshot, type SavedCommandList, type ServiceList, type ServiceView } from "../shared/types.js";
import { createServices } from "./services.js";
import { createCommands } from "./commands.js";
import { createCommandCentre, servicesCard, BUILT_IN_DOMAINS } from "./command-centre.js";
import type { ApprovalEngine } from "./approval/engine.js";
import { startHarness, type Harness } from "./wave4-testing.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const config = ConfigSchema.parse({});
// load()/list() never reach the engine or the audit log; only Start / Run do.
const engine = {} as ApprovalEngine;
const audit = () => undefined;

const temps: string[] = [];
let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** A temp data home holding a COPY of `src` as `name` (the original is never opened for writing). */
function copyToTemp(src: string, name: string): { home: string; file: string } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-pkgc-"));
  temps.push(home);
  const file = path.join(home, name);
  fs.copyFileSync(src, file);
  return { home, file };
}

function loadServices(src: string, platform: NodeJS.Platform) {
  const { home, file } = copyToTemp(src, "services.json");
  return createServices({ file, config, engine, audit, dataHome: home, secrets: [], platform, log: () => {} }).load();
}

function loadCommands(src: string, platform: NodeJS.Platform) {
  const { home, file } = copyToTemp(src, "commands.json");
  return createCommands({ file, config, engine, audit, dataHome: home, secrets: [], platform, log: () => {} }).load();
}

const examples = path.join(repoRoot, "catalog", "services");

describe("seed files load through the real parsers", () => {
  it("the repo's services.example.json: every entry valid; the Windows one is blocked on linux only", () => {
    const linux = loadServices(path.join(examples, "services.example.json"), "linux");
    expect(linux.error).toBeUndefined();
    expect(linux.entries.filter((e) => e.view.problem)).toEqual([]);
    expect(linux.entries.length).toBeGreaterThanOrEqual(3);
    expect(linux.entries.find((e) => e.view.id === "desktop-helper")!.view.platformBlocked).toBe(true);
    expect(linux.entries.find((e) => e.view.id === "notes-rest")!.view.launchable).toBe(false);
    const win = loadServices(path.join(examples, "services.example.json"), "win32");
    expect(win.entries.every((e) => !e.view.platformBlocked)).toBe(true);
  });

  it("the repo's commands.example.json: every entry valid, quickLaunch reaches the view", () => {
    const r = loadCommands(path.join(examples, "commands.example.json"), "linux");
    expect(r.error).toBeUndefined();
    expect(r.entries.filter((e) => e.view.problem)).toEqual([]);
    expect(r.entries.filter((e) => e.view.quickLaunch).map((e) => e.view.id)).toEqual(["daily-notes", "weekly-review", "meeting-notes"]);
    expect(r.entries.find((e) => e.view.id === "logon-services")!.view).toMatchObject({ platformBlocked: true, platforms: ["win32"] });
  });

  it("a temp data home seeded with COPIES of both examples (as a fresh install would) serves them through the real routes", async () => {
    // Review M3: this replaces two blocks that read the developer's own data
    // home. Only the repo's generic examples are used, in a temp home.
    h = await startHarness("vs-pkgc-seed-", {
      homeFiles: {
        "services.json": fs.readFileSync(path.join(examples, "services.example.json"), "utf8"),
        "commands.json": fs.readFileSync(path.join(examples, "commands.example.json"), "utf8"),
      },
    });
    expect(h.home.startsWith(h.fx.root)).toBe(true);
    const s = (await h.api<ServiceList>("GET", "/services")).body;
    expect(s.services.filter((v) => v.problem)).toEqual([]);
    const blocked = s.services.filter((v) => v.platformBlocked).map((v) => v.id);
    if (process.platform === "win32") expect(blocked).toEqual([]);
    else expect(blocked).toEqual(["desktop-helper"]);
    const c = (await h.api<SavedCommandList>("GET", "/commands")).body;
    expect(c.commands.filter((v) => v.problem)).toEqual([]);
    expect(c.commands.filter((v) => v.quickLaunch).map((v) => v.id)).toEqual(["daily-notes", "weekly-review", "meeting-notes"]);
    expect(c.commands.find((v) => v.id === "logon-services")!.platformBlocked).toBe(process.platform !== "win32");
  });
});

describe("platform gating by host OS", () => {
  it("a probe-only entry limited to win32 is blocked on linux (it was never gated before), an unlimited one is not", () => {
    const { home, file } = copyToTemp(path.join(examples, "services.example.json"), "services.json");
    fs.writeFileSync(file, JSON.stringify([{ id: "laptop-app", port: 4100, platforms: ["win32"] }, { id: "anywhere", port: 4101 }]));
    const mk = (platform: NodeJS.Platform) => createServices({ file, config, engine, audit, dataHome: home, secrets: [], platform, log: () => {} }).load().entries.map((e) => e.view);
    expect(mk("linux").map((v) => [v.id, v.platformBlocked, v.platforms])).toEqual([["laptop-app", true, ["win32"]], ["anywhere", false, undefined]]);
    expect(mk("win32").map((v) => v.platformBlocked)).toEqual([false, false]);
  });

  it("GET /api/services and /api/commands report hostPlatform", async () => {
    h = await startHarness("vs-pkgc-host-", {
      homeFiles: {
        "services.json": JSON.stringify([{ id: "win-tile", label: "Windows tile", port: 1, argv: ["powershell", "-File", "x.ps1"], platforms: ["win32"] }]),
        "commands.json": JSON.stringify([{ id: "dock-me", argv: ["git", "status"], quickLaunch: true }]),
      },
    });
    const s = await h.api<ServiceList>("GET", "/services");
    expect(s.body.hostPlatform).toBe(process.platform);
    const c = await h.api<SavedCommandList>("GET", "/commands");
    expect(c.body.hostPlatform).toBe(process.platform);
    expect(c.body.commands[0]).toMatchObject({ id: "dock-me", quickLaunch: true });
    if (process.platform !== "win32") expect(s.body.services[0]).toMatchObject({ id: "win-tile", platformBlocked: true, platforms: ["win32"], online: false });
  });
});

const tile = (over: Partial<ServiceView>): ServiceView => ({ id: "x", label: "X", description: "", port: 3000, url: "", argv: [], online: false, launchable: false, confirm: false, platformBlocked: false, startTimeoutSec: 20, running: false, ...over });

describe("the Command Centre services card", () => {
  it("counts online / offline / Windows only, names at most five tiles (online first) and links to Services", () => {
    const list = [
      tile({ id: "a", label: "A", port: 1, platformBlocked: true }),
      tile({ id: "b", label: "B", port: 2, online: true }),
      tile({ id: "c", label: "C", port: 3 }),
      tile({ id: "d", label: "D", port: 4, platformBlocked: true }),
      tile({ id: "e", label: "E", port: 5, platformBlocked: true }),
      tile({ id: "f", label: "F", port: 6, platformBlocked: true }),
    ];
    const card = servicesCard(list, "linux");
    expect(card).toMatchObject({ id: "services", tone: "warn", status: "1 of 6 online", actions: [{ kind: "view", target: "services", label: "Open Services" }] });
    expect(card.metrics).toEqual([{ label: "online", value: 1 }, { label: "offline", value: 1 }, { label: "Windows only", value: 4 }]);
    expect(card.detail.split("; ")).toEqual(["B :2 online", "C :3 offline", "A :1 Windows only", "D :4 Windows only", "E :5 Windows only"]);
  });

  it("tone (review m4): ok only when every service that can run here is online, warn when one is offline, idle when all are Windows only", () => {
    const winOnly = tile({ id: "w", platformBlocked: true });
    expect(servicesCard([tile({ id: "b", online: true }), winOnly], "linux")).toMatchObject({ tone: "ok", status: "1 of 2 online" });
    expect(servicesCard([tile({ id: "b", online: true }), tile({ id: "c" })], "linux")).toMatchObject({ tone: "warn", status: "1 of 2 online" });
    expect(servicesCard([winOnly, tile({ id: "w2", platformBlocked: true })], "linux")).toMatchObject({ tone: "idle", status: "0 of 2 online" });
    expect(servicesCard([tile({ id: "c" })], "linux").tone).toBe("warn");
  });

  it("idle with no services; warn on an invalid entry or an unreadable file", () => {
    expect(servicesCard([], "linux").tone).toBe("idle");
    expect(servicesCard([tile({ problem: "bad" })], "linux")).toMatchObject({ tone: "warn", status: "1 entry is invalid" });
    expect(servicesCard([], "linux", "services.json is not valid JSON")).toMatchObject({ tone: "warn", detail: "services.json is not valid JSON" });
  });

  it("services and jarvis are built-in ids, so a plugin cannot take them", () => {
    expect(BUILT_IN_DOMAINS).toEqual(expect.arrayContaining(["services", "jarvis"]));
  });

  const ccDeps = {
    config,
    builds: { list: () => [], pendingReviewCap: () => 5 },
    backlog: { list: () => [] },
    mcp: { list: () => [] },
    automations: { jobs: () => [], lastRun: () => undefined, nextRun: () => undefined },
    briefs: { dates: () => [] },
    commands: { list: () => [] },
    plugins: async () => [],
    log: () => {},
  };
  const ids = (s: CommandCentreSnapshot) => s.domains.map((d) => d.id);

  it("the services card is in the snapshot when the listing is wired; jarvis only when its summary is", async () => {
    // An empty, readable services.json adds no card (package F's card budget on a fresh install).
    const empty = { list: async (): Promise<ServiceList> => ({ services: [], hostPlatform: "linux" }) };
    expect(ids(await createCommandCentre({ ...ccDeps, services: empty }).snapshot())).not.toContain("services");
    const broken = { list: async (): Promise<ServiceList> => ({ services: [], hostPlatform: "linux", error: "services.json is not valid JSON" }) };
    expect((await createCommandCentre({ ...ccDeps, services: broken }).snapshot()).domains.find((d) => d.id === "services")!.tone).toBe("warn");
    const services = { list: async (): Promise<ServiceList> => ({ services: [tile({ online: true })], hostPlatform: "linux" }) };
    const without = await createCommandCentre({ ...ccDeps, services }).snapshot();
    expect(ids(without)).toContain("services");
    expect(ids(without)).not.toContain("jarvis");
    const withJ = await createCommandCentre({ ...ccDeps, services, jarvisSummary: () => ({ tone: "ok", status: "Desktop agent offline", detail: "30 actions", metrics: [{ label: "actions", value: 30 }] }) }).snapshot();
    expect(withJ.domains.find((d) => d.id === "jarvis")).toMatchObject({ label: "Voice commands", tone: "ok", status: "Desktop agent offline", detail: "30 actions", metrics: [{ label: "actions", value: 30 }], actions: [{ kind: "view", target: "jarvis", label: "Open Voice commands" }] });
    expect(withJ.summary.domains).toBe(withJ.domains.length);
  });

  it("a throwing jarvis summary is an error card; an unknown tone is idle", async () => {
    const boom = await createCommandCentre({ ...ccDeps, jarvisSummary: () => { throw new Error("hud not loaded"); } }).snapshot();
    expect(boom.domains.find((d) => d.id === "jarvis")).toMatchObject({ tone: "error", detail: "hud not loaded" });
    const odd = await createCommandCentre({ ...ccDeps, jarvisSummary: async () => ({ tone: "purple", summary: "Listening" }) }).snapshot();
    expect(odd.domains.find((d) => d.id === "jarvis")).toMatchObject({ tone: "idle", status: "Listening" });
  });
});
