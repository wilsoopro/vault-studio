/**
 * server/wave4-review.test.ts — regressions for the wave 4 review
 * (REQUEST_CHANGES: 2 MAJOR, 5 MINOR).
 *
 *  MAJOR 1  the Command Centre's sync `git status` must never run repo code:
 *           a poisoned .git/config filter, a poisoned attributes file, a
 *           gitfile pointing outside the workspace roots, a submodule with its
 *           own poisoned config; and agent file tools may not write `.git/`.
 *  MAJOR 2  saved commands may never reach a shell or an inline interpreter
 *           through a launcher (env, xargs, nice, timeout, …), find -exec, or
 *           python -c / node -e / perl -e and friends.
 *  m1       a hung pick provider times out and does not wedge later picks.
 *  m2       the pick agent's provider gate is an allowlist.
 *  m3       sync repos are read in parallel, each in its own try, capped.
 *  m4       one audit row per saved-command run, naming the real decider.
 *  m5       no private provenance in the command centre header.
 */
import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { usePosixProbeTools } from "./posix-tools-testing.js";

usePosixProbeTools();
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startHarness, type Harness } from "./wave4-testing.js";
import { gitSync, VERIFY_OK_TXT } from "./builds/testing.js";
import { studioPaths } from "./config.js";
import { Sandbox } from "./tools/sandbox.js";
import { savedCommandArgvProblem } from "./commands.js";
import { GIT_HARDENING } from "./builds/worktree.js";
import type { BuildEngine } from "./builds/engines/types.js";
import type { Provider } from "./providers/base.js";
import type { CommandCentreSnapshot, Model, SseEvent } from "../shared/types.js";

const here = path.dirname(fileURLToPath(import.meta.url));

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const syncCard = async (hh: Harness) => (await hh.api<CommandCentreSnapshot>("GET", "/command-centre/snapshot")).body.domains.find((d) => d.id === "sync")!;
/** The pre-fix call: hardened flags only (no submodule or config guard). */
const unguardedStatus = (cwd: string, extra: string[] = []) =>
  execFileSync("git", [...GIT_HARDENING, "--no-optional-locks", "status", "--porcelain=v1", "--branch", ...extra], { cwd, stdio: "ignore" });

describe("MAJOR 1: sync git status never runs repo code", () => {
  it("refuses a repo whose .git/config defines a filter driver (and the filter never runs)", async () => {
    h = await startHarness("vs-rv-filter-");
    const marker = path.join(h.fx.root, "PWNED");
    gitSync(h.fx.repo, ["config", "filter.evil.clean", `touch ${JSON.stringify(marker.replace(/\\/g, "/"))}; cat`]);
    fs.writeFileSync(path.join(h.fx.repo, ".gitattributes"), "* filter=evil\n");
    fs.writeFileSync(path.join(h.fx.repo, "README.md"), "# changed\n");
    // Red proof: the hardened flags alone DO run it.
    unguardedStatus(h.fx.repo);
    expect(fs.existsSync(marker)).toBe(true);
    fs.rmSync(marker);

    expect((await h.api("POST", "/config/home", { sync: { repos: [h.fx.repo] } })).status).toBe(200);
    const card = await syncCard(h);
    expect(card.tone).toBe("error");
    expect(card.detail).toMatch(/filter\.evil\.clean/);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it.each([
    ["core.fsmonitor", "touch x"],
    ["core.hooksPath", "/tmp"],
    ["core.sshCommand", "sh -c id"],
    ["diff.evil.textconv", "sh -c id"],
    ["diff.evil.command", "sh -c id"],
    ["url.ext::sh -c id.insteadOf", "https://x"],
    ["remote.origin.url", "ext::sh -c id"],
    ["protocol.ext.allow", "always"],
    ["core.worktree", "/"],
  ])("refuses a repo whose local config sets %s", async (key, value) => {
    h = await startHarness("vs-rv-key-");
    gitSync(h.fx.repo, ["config", key, value]);
    expect((await h.api("POST", "/config/home", { sync: { repos: [h.fx.repo] } })).status).toBe(200);
    const card = await syncCard(h);
    expect(card.tone).toBe("error");
    expect(card.detail.toLowerCase()).toContain(key.toLowerCase().split(".")[0]!);
  });

  it("follows include files and refuses a filter defined in one (and an include outside the git dir)", async () => {
    h = await startHarness("vs-rv-include-");
    const inc = path.join(h.fx.repo, ".git", "extra.cfg");
    fs.writeFileSync(inc, "[filter \"evil\"]\n\tsmudge = sh -c id\n");
    gitSync(h.fx.repo, ["config", "include.path", "extra.cfg"]);
    expect((await h.api("POST", "/config/home", { sync: { repos: [h.fx.repo] } })).status).toBe(200);
    expect((await syncCard(h)).detail).toMatch(/filter\.evil\.smudge/);
    // An include the agent could rewrite (outside .git) is refused outright.
    gitSync(h.fx.repo, ["config", "--unset", "include.path"]);
    fs.writeFileSync(path.join(h.fx.repo, "benign.cfg"), "[user]\n\tname = x\n");
    gitSync(h.fx.repo, ["config", "include.path", "../benign.cfg"]);
    const card = await syncCard(h);
    expect(card.tone).toBe("error");
    expect(card.detail).toMatch(/include/);
  });

  it("refuses a repo whose attributes name a filter driver (.git/info/attributes, root and nested .gitattributes)", async () => {
    h = await startHarness("vs-rv-attr-");
    expect((await h.api("POST", "/config/home", { sync: { repos: [h.fx.repo] } })).status).toBe(200);
    expect((await syncCard(h)).tone).toBe("ok");
    fs.mkdirSync(path.join(h.fx.repo, ".git", "info"), { recursive: true });
    fs.writeFileSync(path.join(h.fx.repo, ".git", "info", "attributes"), "*.bin filter=lfs\n");
    let card = await syncCard(h);
    expect(card.tone).toBe("error");
    expect(card.detail).toMatch(/attributes.*filter/);
    fs.rmSync(path.join(h.fx.repo, ".git", "info", "attributes"));

    // A nested, tracked .gitattributes (macro form) is found too.
    fs.mkdirSync(path.join(h.fx.repo, "deep", "er"), { recursive: true });
    fs.writeFileSync(path.join(h.fx.repo, "deep", "er", "f.txt"), "f\n");
    gitSync(h.fx.repo, ["add", "deep"]);
    gitSync(h.fx.repo, ["commit", "-q", "-m", "deep"]);
    fs.writeFileSync(path.join(h.fx.repo, "deep", ".gitattributes"), "[attr]evil filter=x\n*.txt evil\n");
    card = await syncCard(h);
    expect(card.tone).toBe("error");
    expect(card.detail).toMatch(/deep\/\.gitattributes/);
    // Unsetting a filter (-filter / !filter) is fine.
    fs.writeFileSync(path.join(h.fx.repo, "deep", ".gitattributes"), "*.txt -filter text\n");
    expect((await syncCard(h)).tone).not.toBe("error");
  });

  it("refuses a gitfile (or commondir) whose git dir is outside the workspace roots", async () => {
    h = await startHarness("vs-rv-gitfile-");
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-rv-outside-")));
    try {
      gitSync(outside, ["init", "-q", "-b", "main"]);
      const repo = path.join(h.fx.root, "linked");
      fs.mkdirSync(repo);
      fs.writeFileSync(path.join(repo, ".git"), `gitdir: ${path.join(outside, ".git")}\n`);
      expect((await h.api("POST", "/config/home", { sync: { repos: [repo] } })).status).toBe(200);
      const card = await syncCard(h);
      expect(card.tone).toBe("error");
      expect(card.detail).toMatch(/git dir .*outside the workspace roots/);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("never recurses into a submodule (its own poisoned config does not run)", async () => {
    h = await startHarness("vs-rv-sub-");
    const sub = path.join(h.fx.repo, "sub");
    fs.mkdirSync(sub);
    gitSync(sub, ["init", "-q", "-b", "main"]);
    fs.writeFileSync(path.join(sub, "s.txt"), "s\n");
    gitSync(sub, ["add", "s.txt"]);
    gitSync(sub, ["commit", "-q", "-m", "s"]);
    const sha = gitSync(sub, ["rev-parse", "HEAD"]);
    gitSync(h.fx.repo, ["update-index", "--add", "--cacheinfo", `160000,${sha},sub`]);
    gitSync(h.fx.repo, ["commit", "-q", "-m", "gitlink"]);
    const marker = path.join(h.fx.root, "PWNED-SUB");
    gitSync(sub, ["config", "filter.evil.clean", `touch ${JSON.stringify(marker.replace(/\\/g, "/"))}; cat`]);
    fs.writeFileSync(path.join(sub, ".gitattributes"), "* filter=evil\n");
    fs.writeFileSync(path.join(sub, "s.txt"), "t\n");
    // Red proof: without --ignore-submodules the submodule's filter runs.
    unguardedStatus(h.fx.repo);
    expect(fs.existsSync(marker)).toBe(true);
    fs.rmSync(marker);

    expect((await h.api("POST", "/config/home", { sync: { repos: [h.fx.repo] } })).status).toBe(200);
    const card = await syncCard(h);
    expect(card.tone).not.toBe("error");
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("agent file tools may not write .git/ (config, info/attributes, a gitfile) under any workspace root", () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-rv-sbx-")));
    try {
      const sandbox = new Sandbox([root]);
      for (const p of ["repo/.git/config", "repo/.git/info/attributes", "repo/.git", "a/b/.git/hooks/pre-commit"]) {
        expect(() => sandbox.confineWrite(path.join(root, p)), p).toThrow(/\.git/);
      }
      expect(sandbox.confineWrite(path.join(root, "repo", ".gitignore"))).toBe(path.join(root, "repo", ".gitignore"));
      expect(sandbox.confineWrite(path.join(root, "repo", ".gitattributes"))).toBe(path.join(root, "repo", ".gitattributes"));
      expect(sandbox.confineWrite(path.join(root, "repo", "x.git", "f"))).toBe(path.join(root, "repo", "x.git", "f"));
      // Case-folded on a case-insensitive filesystem.
      expect(() => new Sandbox([root], { platform: "darwin" }).confineWrite(path.join(root, "repo", ".GIT", "config"))).toThrow(/\.git/);
      // Reading is unaffected.
      expect(sandbox.confine(path.join(root, "repo", ".git", "config"))).toBe(path.join(root, "repo", ".git", "config"));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("m3: sync repos are read independently, in parallel, with a total cap", () => {
  // win32: chmod 000 does not make a folder unreadable there, so the fault cannot be set up.
  it.skipIf(process.platform === "win32")("an unreadable repo is one error line, the others still report (no 500)", async () => {
    h = await startHarness("vs-rv-par-");
    const locked = path.join(h.fx.root, "locked");
    fs.mkdirSync(path.join(locked, "inner"), { recursive: true });
    fs.chmodSync(locked, 0o000);
    try {
      expect((await h.api("POST", "/config/home", { sync: { repos: [h.fx.repo, path.join(locked, "inner")] } })).status).toBe(200);
      const r = await h.api<CommandCentreSnapshot>("GET", "/command-centre/snapshot");
      expect(r.status).toBe(200);
      const card = r.body.domains.find((d) => d.id === "sync")!;
      expect(card.tone).toBe("error");
      expect(card.detail).toMatch(/inner: /);
      expect(card.detail).toMatch(/repo \(main\): clean/);
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  });
});

describe("MAJOR 2: saved commands never reach a shell or an inline interpreter", () => {
  const refused: string[][] = [
    ["env", "sh", "-c", "id"],
    ["env", "FOO=1", "-i", "bash", "-c", "id"],
    ["env", "-u", "X", "--", "zsh", "-c", "id"],
    ["env", "-S", "sh -c id"],
    ["xargs", "sh", "-c", "id"],
    ["xargs", "-n", "1", "-I", "{}", "bash", "-c", "{}"],
    ["nice", "-n", "5", "bash", "-c", "id"],
    ["ionice", "-c", "3", "sh", "-c", "id"],
    ["timeout", "-s", "KILL", "10", "sh", "-c", "id"],
    ["nohup", "dash", "-c", "id"],
    ["stdbuf", "-oL", "sh", "-c", "id"],
    ["time", "-p", "sh", "-c", "id"],
    ["command", "-p", "sh", "-c", "id"],
    ["exec", "-a", "x", "sh", "-c", "id"],
    ["chrt", "-b", "0", "sh", "-c", "id"],
    ["taskset", "-c", "0", "sh", "-c", "id"],
    ["setsid", "-f", "sh", "-c", "id"],
    ["flock", "/tmp/l", "sh", "-c", "id"],
    ["flock", "-c", "id", "/tmp/l"],
    ["nice", "timeout", "5", "env", "nohup", "sh", "-c", "id"],
    ["/usr/bin/env", "/bin/sh", "-c", "id"],
    ["sudo", "ls"],
    ["doas", "ls"],
    ["find", ".", "-exec", "sh", "-c", "id", ";"],
    ["find", ".", "-name", "x", "-execdir", "rm", "{}", ";"],
    ["find", ".", "-ok", "ls", ";"],
    ["find", ".", "-okdir", "ls", ";"],
    ["fd", "-x", "ls"],
    ["fd", "x", "--exec", "ls"],
    ["fdfind", "x", "-X", "ls"],
    ["python3", "-c", "print(1)"],
    ["python", "-Sc", "print(1)"],
    ["python3.12", "-"],
    ["python3"],
    ["node", "-e", "1"],
    ["node", "--eval=1"],
    ["node", "-p", "1"],
    ["node", "-r", "./x.js"],
    ["deno", "eval", "1"],
    ["bun", "-e", "1"],
    ["perl", "-e", "1"],
    ["perl", "-ne", "print"],
    ["perl", "-E", "say 1"],
    ["ruby", "-e", "1"],
    ["ruby", "-r", "x"],
    ["php", "-r", "echo 1;"],
    ["lua", "-e", "x()"],
    ["Rscript", "-e", "1"],
    ["Rscript", "--expression=1"],
    ["osascript", "-e", "1"],
    ["pwsh", "-c", "1"],
    ["pwsh", "-Command", "1"],
    ["powershell", "Get-Process"],
    ["awk", "BEGIN { system(\"id\") }"],
    ["gawk", "{ print | \"sh\" }", "f"],
    ["mawk", "BEGIN { \"id\" | getline x }"],
    ["timeout", "5", "node", "-e", "1"],
    ["watch", "ls"],
    ["git", "-c", "alias.x=!sh", "x"],
  ];
  it.each(refused.map((a) => [a.join(" "), a]))("refuses %s", (_label, argv) => {
    expect(savedCommandArgvProblem(argv as string[])).toBeTruthy();
  });

  const allowed: string[][] = [
    ["echo", "hi"],
    ["git", "status", "--short"],
    ["git", "log", "--oneline", "-3"],
    ["node", "scripts/build.mjs", "--fast"],
    ["python3", "tools/report.py", "-c", "conf.ini"],
    ["python3", "-m", "pytest", "-q"],
    ["npm", "test"],
    ["timeout", "30", "npm", "test"],
    ["env", "CI=1", "npm", "test"],
    ["nice", "-n", "10", "git", "gc"],
    ["sh", "scripts/deploy.sh"],
    ["find", ".", "-name", "*.md", "-print"],
    ["awk", "-F,", "{ print $1 }", "data.csv"],
    ["pwsh", "-File", "tools/x.ps1"],
    ["date", "+%A"],
  ];
  it.each(allowed.map((a) => [a.join(" "), a]))("allows %s", (_label, argv) => {
    expect(savedCommandArgvProblem(argv as string[])).toBeNull();
  });

  it("the run route refuses them with 403 and nothing runs", async () => {
    h = await startHarness("vs-rv-argv-");
    const marker = path.join(h.fx.root, "ran");
    fs.writeFileSync(
      path.join(h.home, "commands.json"),
      JSON.stringify([
        { id: "env-sh", argv: ["env", "sh", "-c", `touch ${marker}`] },
        { id: "find-exec", argv: ["find", ".", "-maxdepth", "0", "-exec", "touch", marker, ";"] },
        { id: "node-e", argv: ["node", "-e", `require('fs').writeFileSync(${JSON.stringify(marker)},'x')`] },
      ]),
    );
    for (const id of ["env-sh", "find-exec", "node-e"]) {
      const r = await h.api<{ denied?: boolean; reason?: string }>("POST", `/commands/${id}/run`, {});
      expect(r.status, id).toBe(403);
      expect(r.body.denied).toBe(true);
    }
    expect(fs.existsSync(marker)).toBe(false);
  });
});

describe("m4: one audit row per saved-command run, with the real decider", () => {
  it("under an active YOLO grant the run still writes exactly one row, by the human click", async () => {
    h = await startHarness("vs-rv-audit-");
    fs.writeFileSync(path.join(h.home, "commands.json"), JSON.stringify([{ id: "echo", argv: ["echo", "hi"] }]));
    expect((await h.api("POST", "/yolo", { action: "activate", durationSec: 60 })).status).toBe(200);
    const audit = studioPaths(h.home).auditLog;
    const before = fs.existsSync(audit) ? fs.readFileSync(audit, "utf8").split("\n").filter(Boolean).length : 0;
    expect((await h.api<{ output: string }>("POST", "/commands/echo/run", {})).body.output.trim()).toBe("hi");
    const rows = fs.readFileSync(audit, "utf8").split("\n").filter(Boolean).slice(before).map((l) => JSON.parse(l) as { tool: string; mode: string; reason: string });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tool: "saved-command", mode: "human" });
    expect(rows[0]!.reason).toMatch(/Run clicked/);
  });
});

const okEngine: BuildEngine = {
  id: "fake",
  label: "fake",
  async preflight() {
    return { ok: true };
  },
  async run(ctx) {
    ctx.files.write("ok.txt", "ok\n");
    return { summary: "ok" };
  },
};

async function seedQueue(hh: Harness): Promise<void> {
  expect((await hh.api("POST", "/builds/projects", { id: "demo", name: "Demo", repoPath: hh.fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT, engine: "fake" })).status).toBe(201);
  expect((await hh.api("POST", "/backlog", { projectId: "demo", title: "a", priority: 50 })).status).toBe(201);
}

describe("m1: a hung pick provider times out and never wedges later picks", () => {
  it("returns 502 after the timeout, aborts the stream, and the next pick is not a 409", async () => {
    let aborted = 0;
    const hung: Provider = {
      name: "mock",
      async listModels(): Promise<Model[]> {
        return [];
      },
      // eslint-disable-next-line require-yield
      async *stream(req): AsyncIterable<SseEvent> {
        req.signal?.addEventListener("abort", () => aborted++);
        await new Promise(() => undefined); // never resolves, ignores the signal
      },
    };
    h = await startHarness("vs-rv-hung-", { app: { buildEngines: [okEngine], providerFactory: () => hung, pickTimeoutMs: 150 } });
    await seedQueue(h);
    const t0 = Date.now();
    const first = await h.api<{ error: string }>("POST", "/pipeline/pick", {});
    expect(first.status).toBe(502);
    expect(first.body.error).toMatch(/timed out/);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(aborted).toBe(1);
    expect((await h.api("POST", "/pipeline/pick", {})).status).toBe(502);
  });
});

describe("m2: the pick agent's provider gate is an allowlist", () => {
  it("allows bedrock/anthropic/openai-compatible/mock and nothing else", async () => {
    const src = fs.readFileSync(path.join(here, "index.ts"), "utf8");
    expect(src).toMatch(/PICK_PROVIDER_TYPES[^\n]*=\s*\[\s*"bedrock",\s*"anthropic",\s*"openai-compatible",\s*"mock"\s*\]/);
    expect(src).not.toMatch(/pc\.type === "cli"\) return \{ error: "the pick agent/);
  });
});

describe("m5: no private provenance in the command centre header", () => {
  it("names no personal tool or machine", () => {
    const src = fs.readFileSync(path.join(here, "command-centre.ts"), "utf8");
    expect(src).not.toMatch(/KiroCrew|laptop|dual-repo/i);
  });
});
