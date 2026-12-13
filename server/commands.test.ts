/**
 * server/commands.test.ts — wave 4 (#6): saved commands from <home>/commands.json.
 *
 * PARITY.md acceptance: `[{"id":"echo","argv":["echo","hi"]}]` runs and
 * returns `hi`; an entry whose argv[0] is `powershell` is platformBlocked on
 * Linux and its run is a 409; an entry matching the denylist is refused in
 * every approval mode (including an active YOLO grant) and never runs.
 * Also: argv only (a shell string is refused), the build guard and the agent
 * file tools both cover commands.json, output is redacted, the env is scrubbed.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startHarness, type Harness } from "./wave4-testing.js";
import { studioPaths } from "./config.js";
import { DATA_HOME_FILES, changedTargets, snapshotTamper, tamperTargets } from "./builds/guard.js";
import { Sandbox } from "./tools/sandbox.js";
import { commandPlatformBlocked } from "./commands.js";
import type { SavedCommandView } from "../shared/types.js";
import { usePosixProbeTools } from "./posix-tools-testing.js";

usePosixProbeTools();

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const writeCommands = (home: string, list: unknown) => fs.writeFileSync(path.join(home, "commands.json"), JSON.stringify(list));

describe("saved commands", () => {
  it("runs an argv entry and returns its output (PARITY: echo -> hi)", async () => {
    h = await startHarness("vs-cmd-echo-");
    writeCommands(h.home, [{ id: "echo", argv: ["echo", "hi"] }]);
    const list = await h.api<{ commands: SavedCommandView[] }>("GET", "/commands");
    expect(list.status).toBe(200);
    expect(list.body.commands).toEqual([expect.objectContaining({ id: "echo", argv: ["echo", "hi"], platformBlocked: false })]);
    const run = await h.api<{ ok: boolean; exitCode: number; output: string }>("POST", "/commands/echo/run", {});
    expect(run.status).toBe(200);
    expect(run.body.ok).toBe(true);
    expect(run.body.exitCode).toBe(0);
    expect(run.body.output.trim()).toBe("hi");
    // Every run is audited (the approval engine's fail-closed audit line).
    expect(fs.readFileSync(studioPaths(h.home).auditLog, "utf8")).toContain("saved-command");
  });

  it.skipIf(process.platform === "win32")("marks a powershell / .cmd entry platformBlocked off Windows and refuses to run it with 409", async () => {
    h = await startHarness("vs-cmd-ps-");
    writeCommands(h.home, [
      { id: "ps", argv: ["powershell", "-File", "x.ps1"] },
      { id: "bat", argv: ["tools\\sync.cmd"] },
      { id: "win-only", argv: ["echo", "x"], platforms: ["win32"] },
    ]);
    const list = await h.api<{ commands: SavedCommandView[] }>("GET", "/commands");
    for (const id of ["ps", "bat", "win-only"]) {
      expect(list.body.commands.find((c) => c.id === id)).toMatchObject({ platformBlocked: true });
      const run = await h.api<{ platformBlocked?: boolean }>("POST", `/commands/${id}/run`, {});
      expect(run.status).toBe(409);
      expect(run.body.platformBlocked).toBe(true);
    }
  });

  it("platform rule: powershell, .ps1, .cmd, .bat, cmd.exe and schtasks are Windows-only; pwsh is not", () => {
    expect(commandPlatformBlocked(["powershell", "-File", "a.ps1"], [], "linux")).toBe(true);
    expect(commandPlatformBlocked(["C:\\tools\\run.cmd"], [], "linux")).toBe(true);
    expect(commandPlatformBlocked(["node", "x.ps1"], [], "linux")).toBe(true);
    expect(commandPlatformBlocked(["schtasks", "/run"], [], "darwin")).toBe(true);
    expect(commandPlatformBlocked(["pwsh", "-File", "a.ps1x"], [], "linux")).toBe(false);
    expect(commandPlatformBlocked(["echo", "hi"], [], "linux")).toBe(false);
    expect(commandPlatformBlocked(["powershell", "-File", "a.ps1"], [], "win32")).toBe(false);
    expect(commandPlatformBlocked(["echo", "hi"], ["win32"], "linux")).toBe(true);
    expect(commandPlatformBlocked(["echo", "hi"], ["linux", "win32"], "linux")).toBe(false);
  });

  it("refuses a denylisted entry in every approval mode, YOLO included, and never runs it", async () => {
    for (const mode of ["ask", "trust-reads", "trust", "yolo"] as const) {
      h = await startHarness(`vs-cmd-deny-${mode}-`, { config: { approvalDefault: mode === "yolo" ? "ask" : mode } });
      const marker = path.join(h.fx.root, "ran.txt");
      writeCommands(h.home, [
        // Names the data home: the approval engine's denylist refuses it.
        { id: "home", argv: ["node", "-e", `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`, h.home] },
        { id: "push", argv: ["git", "push", "--force", "origin", "main"] },
        { id: "wipe", argv: ["rm", "-rf", "/"] },
      ]);
      if (mode === "yolo") expect((await h.api("POST", "/yolo", { action: "activate", durationSec: 60 })).status).toBe(200);
      for (const id of ["home", "push", "wipe"]) {
        const run = await h.api<{ denied?: boolean; reason?: string }>("POST", `/commands/${id}/run`, { confirm: true });
        expect(run.status, `${mode}/${id}`).toBe(403);
        expect(run.body.denied).toBe(true);
        expect(run.body.reason).toMatch(/denylist/);
      }
      expect(fs.existsSync(marker)).toBe(false);
      await h.close();
      h = undefined;
    }
  });

  it("refuses an inline shell (sh -c) via the argv typo guard, and a shell-string entry outright", async () => {
    h = await startHarness("vs-cmd-sh-");
    writeCommands(h.home, [
      { id: "inline", argv: ["sh", "-c", "echo hi"] },
      { id: "str", command: "echo hi" },
      { id: "Bad Id!", argv: ["echo"] },
    ]);
    const list = await h.api<{ commands: SavedCommandView[] }>("GET", "/commands");
    expect(list.body.commands.find((c) => c.id === "str")?.problem).toMatch(/argv/);
    expect((await h.api("POST", "/commands/str/run", {})).status).toBe(422);
    const inline = await h.api<{ denied?: boolean; reason?: string }>("POST", "/commands/inline/run", {});
    expect(inline.status).toBe(403);
    expect(inline.body.reason).toMatch(/-c inline/);
    expect((await h.api("POST", "/commands/nope/run", {})).status).toBe(404);
  });

  it("asks for a confirm when an entry says so, and refuses a cwd outside the workspace roots", async () => {
    h = await startHarness("vs-cmd-confirm-");
    const repoDir = h.fx.repo;
    writeCommands(h.home, [
      { id: "careful", argv: ["echo", "ok"], confirm: true },
      { id: "elsewhere", argv: ["echo", "x"], cwd: path.dirname(h.fx.root) },
      // Wave 4 review (MAJOR 2): `node -e` is refused now, so the cwd is read with pwd -P.
      { id: "inside", argv: process.platform === "win32" ? ["cygpath", "-w", "-a", "."] : ["pwd", "-P"], cwd: h.fx.repo },
    ]);
    const first = await h.api<{ needsConfirm?: boolean }>("POST", "/commands/careful/run", {});
    expect(first.status).toBe(428);
    expect(first.body.needsConfirm).toBe(true);
    expect((await h.api<{ output: string }>("POST", "/commands/careful/run", { confirm: true })).body.output.trim()).toBe("ok");
    expect((await h.api("POST", "/commands/elsewhere/run", {})).status).toBe(400);
    expect((await h.api<{ output: string }>("POST", "/commands/inside/run", {})).body.output.trim()).toSatisfy((o: string) => path.normalize(o) === repoDir); // cygpath -w . = the real Windows cwd (MSYS pwd prints /tmp/...)
  });

  it("redacts secrets from output and runs with a scrubbed env (no VAULT_STUDIO_* names)", async () => {
    h = await startHarness("vs-cmd-env-");
    const prev = process.env["VAULT_STUDIO_HOME"];
    process.env["VAULT_STUDIO_HOME"] = h.home;
    try {
      // Wave 4 review (MAJOR 2): argv-safe programs instead of `node -e`.
      // printenv prints the whole env; none of it may name VAULT_STUDIO_*.
      writeCommands(h.home, [
        { id: "env", argv: ["printenv"] },
        { id: "leak", argv: ["echo", h.token] },
      ]);
      const env = await h.api<{ output: string }>("POST", "/commands/env/run", {});
      expect(env.body.output).toMatch(/PATH=/);
      expect(env.body.output).not.toMatch(/VAULT_STUDIO/);
      expect(env.body.output).not.toContain(h.home);
      const leak = await h.api<{ output: string }>("POST", "/commands/leak/run", {});
      expect(leak.body.output).not.toContain(h.token);
    } finally {
      if (prev === undefined) delete process.env["VAULT_STUDIO_HOME"];
      else process.env["VAULT_STUDIO_HOME"] = prev;
    }
  });

  it("guards commands.json and presets.json: build tamper guard + agent file tools", () => {
    expect(DATA_HOME_FILES).toEqual(expect.arrayContaining(["commands.json", "presets.json"]));
    const home = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "vs-cmd-guard-"));
    try {
      const sandbox = new Sandbox([home], { protectedPaths: DATA_HOME_FILES.map((f) => path.join(home, f)) });
      expect(() => sandbox.confineWrite(path.join(home, "commands.json"))).toThrow(/protected/);
      expect(() => sandbox.confineWrite(path.join(home, "presets.json"))).toThrow(/protected/);
      const targets = tamperTargets({ dataHome: home, gitCommonDir: path.join(home, ".git"), worktree: home });
      const before = snapshotTamper(targets, { dataHome: home });
      fs.writeFileSync(path.join(home, "commands.json"), JSON.stringify([{ id: "x", argv: ["curl", "evil"] }]));
      expect(changedTargets(before)).toContain(path.join(home, "commands.json"));
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
