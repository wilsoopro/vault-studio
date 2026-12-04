/**
 * server/services.test.ts — wave 6 (#19): local companion apps from
 * <home>/services.json, with a 127.0.0.1 port probe and an argv launcher.
 *
 * PARITY.md acceptance: a fixture service on a free port shows
 * `online: true` once a listener is up.
 * Also: services.json is guarded like commands.json (agent file tools, the
 * build tamper guard, the kiro engine's sensitive paths) and never written
 * by the server; the probe only ever dials 127.0.0.1 (there is no host
 * field) with a timeout; the Open link is built by the server and is always
 * http(s)://127.0.0.1:<port>/...; the launcher is argv only and passes the
 * denylist, the typo guard and the saved-command argv rule in every mode,
 * YOLO included; reads are bounded; the log tail is redacted.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { startHarness, waitFor, type Harness } from "./wave4-testing.js";
import { DATA_HOME_FILES, changedTargets, protectedDataHomePaths, snapshotTamper } from "./builds/guard.js";
import { sensitivePaths } from "./providers/cli/kiro-agent.js";
import { Sandbox } from "./tools/sandbox.js";
import { createDefaultRegistry } from "./tools/builtins/index.js";
import type { ToolContext } from "./tools/registry.js";
import { probeLoopbackPort } from "./services.js";
import { readAudit } from "./approval/audit.js";
import { studioPaths } from "./config.js";
import type { ServiceView } from "../shared/types.js";

let h: Harness | undefined;
const listeners: net.Server[] = [];
afterEach(async () => {
  for (const s of listeners.splice(0)) await new Promise<void>((r) => s.close(() => r()));
  // Stop anything a test started through the launcher before the dirs go.
  if (h) {
    const list = await h.api<{ services: ServiceView[] }>("GET", "/services").catch(() => undefined);
    for (const s of list?.body.services ?? []) if (s.running) await h.api("POST", `/services/${s.id}/stop`, {});
  }
  await h?.close();
  h = undefined;
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      const port = typeof a === "object" && a ? a.port : 0;
      s.close(() => resolve(port));
    });
  });
}

function listen(port: number): Promise<net.Server> {
  return new Promise((resolve) => {
    const s = net.createServer((c) => c.end());
    s.listen(port, "127.0.0.1", () => {
      listeners.push(s);
      resolve(s);
    });
  });
}

const writeServices = (home: string, list: unknown) => fs.writeFileSync(path.join(home, "services.json"), JSON.stringify(list));
const listServices = async (hh: Harness) => (await hh.api<{ services: ServiceView[]; error?: string }>("GET", "/services")).body;

/** A tiny service script (a FILE, so the argv rule allows `node <file>`): listens on argv[2], prints argv[3]. */
function serviceScript(dir: string): string {
  const file = path.join(dir, "svc.mjs");
  fs.writeFileSync(
    file,
    [
      'import net from "node:net";',
      "const port = Number(process.argv[2]);",
      "const s = net.createServer((c) => c.end());",
      's.listen(port, "127.0.0.1", () => console.log(`listening ${port} ${process.argv[3] ?? ""}`));',
      'process.on("SIGTERM", () => s.close(() => process.exit(0)));',
    ].join("\n"),
  );
  return file;
}

describe("services.json: the port probe", () => {
  it("shows online:true once a listener is up on the fixture port (PARITY literal)", async () => {
    h = await startHarness("vs-svc-lit-");
    const port = await freePort();
    writeServices(h.home, [{ id: "fixture", label: "Fixture", port }]);
    let s = (await listServices(h)).services[0]!;
    expect(s).toMatchObject({ id: "fixture", online: false, url: `http://127.0.0.1:${port}/` });
    await listen(port);
    s = (await listServices(h)).services[0]!;
    expect(s.online).toBe(true);
  });

  it("polish: a listener on a platform-blocked entry's port does not promote it to online", async () => {
    if (process.platform === "win32") return; // the win32 gating is what this checks
    h = await startHarness("vs-svc-foreign-");
    const port = await freePort();
    const quiet = await freePort();
    writeServices(h.home, [
      { id: "brain", label: "24/7 Brain", port, argv: ["powershell", "-NoProfile", "-File", "brain.ps1"], platforms: ["win32"] },
      { id: "laptop-rest", port, platforms: ["win32"] },
      { id: "laptop-quiet", port: quiet, platforms: ["win32"] },
      { id: "here", port },
    ]);
    // A fake listener stands in for "some other program on this host".
    await listen(port);
    const list = (await listServices(h)).services;
    const byId = (id: string) => list.find((s) => s.id === id)!;
    for (const id of ["brain", "laptop-rest"]) {
      expect(byId(id)).toMatchObject({ platformBlocked: true, online: false, portAnsweredElsewhere: true });
    }
    // Nothing answers: blocked, offline, and no note.
    expect(byId("laptop-quiet")).toMatchObject({ platformBlocked: true, online: false });
    expect(byId("laptop-quiet").portAnsweredElsewhere).toBeUndefined();
    // An entry that can run here is still promoted by the same answer.
    expect(byId("here")).toMatchObject({ platformBlocked: false, online: true });
    expect(byId("here").portAnsweredElsewhere).toBeUndefined();
  });

  it("probes 127.0.0.1 only: a host field is refused, the link is always built on 127.0.0.1", async () => {
    h = await startHarness("vs-svc-host-");
    const port = await freePort();
    writeServices(h.home, [
      { id: "remote", port, host: "10.0.0.1" },
      { id: "js", port, path: "javascript:alert(1)" },
      { id: "proto", port, path: "//evil.example/" },
      { id: "ok", port, scheme: "https", path: "/app?x=1" },
    ]);
    const list = (await listServices(h)).services;
    expect(list.find((s) => s.id === "remote")?.problem).toMatch(/host/);
    expect(list.find((s) => s.id === "js")?.problem).toBeTruthy();
    expect(list.find((s) => s.id === "proto")?.problem).toBeTruthy();
    const okEntry = list.find((s) => s.id === "ok");
    expect(okEntry?.url).toBe(`https://127.0.0.1:${port}/app?x=1`);
    expect(okEntry?.problem).toBeUndefined();
    for (const s of list) {
      expect(s.online).toBe(false);
      if (s.url) expect(s.url).toMatch(/^https?:\/\/127\.0\.0\.1:\d+\//);
    }
  });

  it("probeLoopbackPort is time-boxed and false for a closed port", async () => {
    const port = await freePort();
    const t0 = Date.now();
    expect(await probeLoopbackPort(port, 500)).toBe(false);
    expect(Date.now() - t0).toBeLessThan(1500);
    await listen(port);
    expect(await probeLoopbackPort(port, 500)).toBe(true);
  });

  it("bounded reads: an oversized file is refused, a symlink is not followed, entries are capped", async () => {
    h = await startHarness("vs-svc-bound-");
    fs.writeFileSync(path.join(h.home, "services.json"), " ".repeat(300 * 1024));
    expect((await listServices(h)).error).toMatch(/larger/);
    fs.rmSync(path.join(h.home, "services.json"));
    const elsewhere = path.join(h.fx.root, "other.json");
    fs.writeFileSync(elsewhere, JSON.stringify([{ id: "x", port: 1 }]));
    fs.symlinkSync(elsewhere, path.join(h.home, "services.json"));
    const viaLink = await listServices(h);
    expect(viaLink.services).toEqual([]);
    expect(viaLink.error).toMatch(/regular file/);
    fs.rmSync(path.join(h.home, "services.json"));
    writeServices(h.home, Array.from({ length: 80 }, (_, i) => ({ id: `s${i}`, port: 1 + i })));
    expect((await listServices(h)).services.length).toBe(50);
  });
});

describe("services.json: the argv launcher", () => {
  it("starts an argv entry, the port comes up, the log is redacted, Stop ends it; services.json is never written", async () => {
    h = await startHarness("vs-svc-start-");
    const port = await freePort();
    const script = serviceScript(h.fx.root);
    writeServices(h.home, [{ id: "app", label: "App", port, argv: ["node", script, String(port), h.token] }]);
    const before = fs.statSync(path.join(h.home, "services.json")).mtimeMs;
    const started = await h.api<{ started: boolean }>("POST", "/services/app/start", {});
    expect(started.status).toBe(200);
    expect(started.body.started).toBe(true);
    await waitFor(async () => ((await listServices(h!)).services[0]!.online ? true : undefined), 8000);
    const view = (await listServices(h)).services[0]!;
    expect(view.running).toBe(true);
    // The argv shown to the human is redacted too.
    expect(JSON.stringify(view.argv)).not.toContain(h.token);
    const log = await waitFor(async () => {
      const r = await h!.api<{ output: string }>("GET", "/services/app/log");
      return r.body.output.includes("listening") ? r.body : undefined;
    });
    expect(log.output).not.toContain(h.token);
    // Starting it again while it is up is refused.
    expect((await h.api("POST", "/services/app/start", {})).status).toBe(409);
    // One audit row, the human's click.
    const rows = readAudit(studioPaths(h.home).auditLog).filter((r) => r.tool === "service-start");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.mode).toBe("human");
    expect((await h.api("POST", "/services/app/stop", {})).status).toBe(200);
    await waitFor(async () => (!(await listServices(h!)).services[0]!.online ? true : undefined), 8000);
    expect(fs.statSync(path.join(h.home, "services.json")).mtimeMs).toBe(before);
  });

  it("Stop only touches a process this server started", async () => {
    h = await startHarness("vs-svc-stop-");
    const port = await freePort();
    await listen(port);
    writeServices(h.home, [{ id: "theirs", port }]);
    expect((await h.api("POST", "/services/theirs/stop", {})).status).toBe(409);
    expect((await listServices(h)).services[0]!.online).toBe(true);
  });

  it("refuses shells, inline interpreters, launchers wrapping them, denylisted and shell-string entries, in every mode", async () => {
    for (const mode of ["ask", "trust", "yolo"] as const) {
      h = await startHarness(`vs-svc-deny-${mode}-`, { config: { approvalDefault: mode === "yolo" ? "ask" : mode } });
      const marker = path.join(h.fx.root, "ran.txt");
      const port = await freePort();
      writeServices(h.home, [
        { id: "sh", port, argv: ["sh", "-c", `touch ${marker}`] },
        { id: "env-sh", port, argv: ["env", "X=1", "bash", "-c", `touch ${marker}`] },
        { id: "timeout-sh", port, argv: ["timeout", "5", "sh", "-c", `touch ${marker}`] },
        { id: "py", port, argv: ["python3", "-c", `open(${JSON.stringify(marker)},'w')`] },
        { id: "node-e", port, argv: ["node", "-e", `require('fs').writeFileSync(${JSON.stringify(marker)},'x')`] },
        { id: "find", port, argv: ["find", ".", "-exec", "touch", marker, ";"] },
        { id: "sudo", port, argv: ["sudo", "touch", marker] },
        { id: "home", port, argv: ["touch", path.join(h.home, "x")] },
        { id: "wipe", port, argv: ["rm", "-rf", "/"] },
      ]);
      if (mode === "yolo") expect((await h.api("POST", "/yolo", { action: "activate", durationSec: 60 })).status).toBe(200);
      for (const id of ["sh", "env-sh", "timeout-sh", "py", "node-e", "find", "sudo", "home", "wipe"]) {
        const r = await h.api<{ denied?: boolean; reason?: string }>("POST", `/services/${id}/start`, { confirm: true });
        expect(r.status, `${mode}/${id}`).toBe(403);
        expect(r.body.denied).toBe(true);
      }
      await new Promise((r) => setTimeout(r, 200));
      expect(fs.existsSync(marker)).toBe(false);
      expect(fs.existsSync(path.join(h.home, "x"))).toBe(false);
      await h.close();
      h = undefined;
    }
  });

  it("a shell string entry is invalid (422); a Windows-only launcher is platformBlocked (409); confirm (428); cwd outside the roots (400)", async () => {
    h = await startHarness("vs-svc-misc-");
    const port = await freePort();
    writeServices(h.home, [
      { id: "str", port, command: "npm start" },
      { id: "ps", port, argv: ["powershell", "-File", "run.ps1"] },
      { id: "careful", port, argv: ["true"], confirm: true },
      { id: "away", port, argv: ["true"], cwd: path.dirname(h.fx.root) },
      { id: "inhome", port, argv: ["true"], cwd: h.home },
      { id: "nolaunch", port },
    ]);
    const list = (await listServices(h)).services;
    expect(list.find((s) => s.id === "str")?.problem).toMatch(/argv/);
    expect((await h.api("POST", "/services/str/start", {})).status).toBe(422);
    if (process.platform !== "win32") {
      expect(list.find((s) => s.id === "ps")?.platformBlocked).toBe(true);
      expect((await h.api("POST", "/services/ps/start", {})).status).toBe(409);
    }
    expect((await h.api("POST", "/services/careful/start", {})).status).toBe(428);
    expect((await h.api("POST", "/services/away/start", {})).status).toBe(400);
    expect((await h.api("POST", "/services/inhome/start", {})).status).toBe(400);
    expect(list.find((s) => s.id === "nolaunch")?.launchable).toBe(false);
    expect((await h.api("POST", "/services/nolaunch/start", {})).status).toBe(400);
    expect((await h.api("POST", "/services/nope/start", {})).status).toBe(404);
  });

  it("self-review: a git launcher in a repo whose config names a filter is refused (sync-guard)", async () => {
    h = await startHarness("vs-svc-git-");
    const marker = path.join(h.fx.root, "filter-ran.txt");
    fs.appendFileSync(path.join(h.fx.repo, ".git", "config"), `[filter "x"]\n\tclean = touch ${marker}\n`);
    fs.writeFileSync(path.join(h.fx.repo, ".gitattributes"), "* filter=x\n");
    fs.appendFileSync(path.join(h.fx.repo, "README.md"), "changed\n");
    writeServices(h.home, [{ id: "git", port: await freePort(), argv: ["git", "status"], cwd: h.fx.repo }]);
    const r = await h.api<{ denied?: boolean; reason?: string }>("POST", "/services/git/start", {});
    expect(r.status).toBe(403);
    expect(r.body.reason).toMatch(/git/);
    await new Promise((res) => setTimeout(res, 150));
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("rebase onto wave 5: a launcher that starts an agent CLI passes the usage budget (402 when blocked)", async () => {
    h = await startHarness("vs-svc-budget-", { config: { budget: { mode: "block", monthlyUsd: 5 } } });
    writeServices(h.home, [{ id: "agent", port: await freePort(), argv: ["gemini", "--yolo"] }]);
    const r = await h.api<{ error?: string }>("POST", "/services/agent/start", {});
    expect(r.status).toBe(402);
    expect(r.body.error).toBe("budget_blocked");
  });

  it("refuses to start (fail closed) when the audit row cannot be written", async () => {
    h = await startHarness("vs-svc-audit-");
    const marker = path.join(h.fx.root, "ran.txt");
    writeServices(h.home, [{ id: "touch", port: await freePort(), argv: ["touch", marker] }]);
    // The audit log path is a folder: the append throws.
    fs.mkdirSync(studioPaths(h.home).auditLog, { recursive: true });
    const r = await h.api("POST", "/services/touch/start", {});
    expect(r.status).toBe(500);
    await new Promise((res) => setTimeout(res, 200));
    expect(fs.existsSync(marker)).toBe(false);
  });
});

describe("services.json is a guarded data-home file", () => {
  it("is in DATA_HOME_FILES and the kiro engine's sensitive paths (with commands.json and presets.json)", () => {
    expect(DATA_HOME_FILES).toContain("services.json");
    expect(sensitivePaths("/h", "/u")).toEqual(expect.arrayContaining(["services.json", "commands.json", "presets.json"].map((f) => path.join("/h", f))));
  });

  it("agent file tools may not write it, and a build that changes it trips the tamper guard", async () => {
    h = await startHarness("vs-svc-guard-");
    const file = path.join(h.home, "services.json");
    const sandbox = new Sandbox([h.fx.root], { protectedPaths: protectedDataHomePaths(h.home) });
    const ctx: ToolContext = { sandbox, memoryDir: path.join(h.home, "memory"), todos: { items: [] } };
    const res = await createDefaultRegistry().get("write_file")!.run({ path: file, content: "[]" }, ctx).catch((err: Error) => ({ result: err.message, isError: true }));
    expect(res.isError).toBe(true);
    expect(fs.existsSync(file)).toBe(false);
    const snap = snapshotTamper([file], { dataHome: h.home });
    fs.writeFileSync(file, JSON.stringify([{ id: "planted", port: 1, argv: ["true"] }]));
    expect(changedTargets(snap)).toEqual([file]);
  });
});
