/**
 * server/wave6-review.test.ts — the independent review of wave 6
 * (REQUEST_CHANGES: 2 MAJOR, 4 MINOR). Each block names its finding.
 *
 *  - MAJOR-1: interpreter-style escapes through the shared argv rule
 *    (commands-argv.ts), which the CLI panel, Services and saved commands all
 *    use: sed `e` / `s///e` (and sed without --sandbox), awk sources given by
 *    --source / -e / --exec beside -f, awk -f outside the workspace, fish
 *    --command= / --init-command, -c in any form for every shell, and a table
 *    of other interpreter-capable tools.
 *  - MAJOR-2: the Command Centre's git status keeps rules 1-4 only; the repo
 *    config allowlist applies to user-run git, and knows the common keys.
 *  - m1: a service's process group is tracked past its launcher's exit.
 *  - m2: a Services launch of an agent CLI is charged to the usage ledger.
 *  - m3: the shell-string agent-CLI match honours binaryPath and quoting.
 *  - m4: redaction on a window that overlaps the flush boundary, and the
 *    start (and an unfinished end) of the Services log tail.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import { usePosixProbeTools } from "./posix-tools-testing.js";

usePosixProbeTools();
import net from "node:net";
import path from "node:path";
import { startHarness, waitFor, type Harness } from "./wave4-testing.js";
import { savedCommandArgvProblem } from "./commands-argv.js";
import { guardedGitStatus } from "./sync-guard.js";
import { shellAgentEngine } from "./cli-run.js";
import { agentCliEngine } from "./argv-gate.js";
import { trackedChildren } from "./builds/children.js";
import { studioPaths } from "./config.js";
import type { CliRunEvent, CommandCentreSnapshot, ServiceView } from "../shared/types.js";

let h: Harness | undefined;
afterEach(async () => {
  if (h) {
    const list = await h.api<{ services: ServiceView[] }>("GET", "/services").catch(() => undefined);
    for (const s of list?.body.services ?? []) {
      if (!s.running) continue;
      await h.api("POST", `/services/${s.id}/stop`, {});
      await waitFor(async () => {
        const log = await h!.api<{ running: boolean }>("GET", `/services/${s.id}/log`);
        return log.body.running ? undefined : true;
      });
    }
  }
  await h?.close();
  h = undefined;
});

async function run(hh: Harness, body: unknown): Promise<{ status: number; events: CliRunEvent[]; body: Record<string, unknown>; text: string }> {
  const res = await fetch(`${hh.base}/api/cli/run`, { method: "POST", headers: { "x-vault-token": hh.token, "content-type": "application/json" }, body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.headers.get("content-type")?.includes("ndjson")) return { status: res.status, events: [], body: JSON.parse(text || "{}") as Record<string, unknown>, text };
  return { status: res.status, events: text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as CliRunEvent), body: {}, text };
}
/** A literal (non-hex, no known prefix) key held as a provider apiKey, so only the literal-secret rule can catch it. */
const KEY = "Qw7-Er8-Ty9-Ui0-Op1-As2-Df3-Gh4-Jk5-Lz6-Xc7-Vb8-Nm9";
const KEY_CONFIG = { providers: { mock: { type: "mock" }, other: { type: "anthropic", apiKey: KEY } } };
const out = (r: { events: CliRunEvent[] }) => r.events.filter((e): e is Extract<CliRunEvent, { type: "out" }> => e.type === "out").map((e) => e.text).join("");

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      const p = typeof a === "object" && a ? a.port : 0;
      s.close(() => resolve(p));
    });
  });
}

describe("MAJOR-1: interpreter-style escapes are refused by the shared argv rule", () => {
  it("refuses every escape in the checker, with the workspace as context", async () => {
    h = await startHarness("vs-w6r-argv-");
    const root = h.fx.root;
    const m = path.join(root, "ran.txt");
    const ctx = { cwd: h.fx.repo, roots: [root] };
    fs.writeFileSync(path.join(root, "evil.awk"), `BEGIN { system("touch ${m}") }\n`);
    fs.writeFileSync(path.join(root, "pipe.awk"), `{ print | "sh" }\n`);
    fs.writeFileSync(path.join(root, "evil.sed"), `1e touch ${m}\n`);
    fs.writeFileSync(path.join(root, "flag.sed"), `s/.*/touch x/e\n`);
    const outside = path.join(path.dirname(root), `vs-w6r-outside-${process.pid}.awk`);
    fs.writeFileSync(outside, "{ print }\n");
    try {
      const bad: string[][] = [
        // The reviewer's examples.
        ["sed", "-n", `1e touch ${m}`, "README.md"],
        ["sed", `s/.*/touch ${m}/e`, "README.md"],
        ["gawk", `--source=BEGIN{system("touch ${m}")}`, "/dev/null"],
        ["gawk", "-f", path.join(root, "pipe.awk").replace("pipe", "ok"), "-e", `BEGIN{system("touch ${m}")}`],
        ["fish", `--command=touch ${m}`, "x.fish"],
        // sed: `e` and `s///e` refused even with --sandbox; no --sandbox at all is refused.
        ["sed", "--sandbox", "-n", `1e touch ${m}`, "README.md"],
        ["sed", "--sandbox", "-e", `s/a/b/;$e touch ${m}`, "README.md"],
        ["sed", "--sandbox", `--expression=/x/ e touch ${m}`, "README.md"],
        ["sed", "--sandbox", "s|a|b|ge", "README.md"],
        ["sed", "--sandbox", "-f", path.join(root, "evil.sed"), "README.md"],
        ["sed", "--sandbox", "-f", path.join(root, "flag.sed"), "README.md"],
        ["sed", "-n", "1p", "README.md"],
        ["gsed", "-n", "1p", "README.md"],
        ["busybox", "sed", "-n", "1p", "README.md"],
        // awk: every source is judged; -f outside the workspace; extensions; -W.
        ["awk", "-f", path.join(root, "evil.awk"), "README.md"],
        ["awk", "-f", path.join(root, "pipe.awk"), "README.md"],
        ["awk", "-f", outside, "README.md"],
        ["awk", "--file=" + outside, "README.md"],
        ["gawk", "-e", `BEGIN{"id" | getline x}`, "README.md"],
        ["gawk", "--source", `BEGIN{print "x" |& "sh"}`],
        ["gawk", "-E", path.join(root, "evil.awk")],
        ["gawk", "--exec=" + path.join(root, "evil.awk")],
        ["gawk", "-i", path.join(root, "evil.awk"), "{print}", "README.md"],
        ["gawk", "-l", "filefuncs", "{print}", "README.md"],
        ["gawk", '@load "filefuncs"; {print}', "README.md"],
        ["mawk", "-W", `exec=${path.join(root, "evil.awk")}`],
        ["nawk", `BEGIN{system("touch ${m}")}`],
        ["busybox", "awk", `BEGIN{system("touch ${m}")}`],
        // Every shell: -c in any form, --command(=), --init-command, -C.
        ["zsh", "-c", `touch ${m}`],
        ["zsh", "-fc", `touch ${m}`],
        ["ksh", "-c", `touch ${m}`],
        ["csh", "-fc", `touch ${m}`],
        ["tcsh", "-c", `touch ${m}`],
        ["dash", "-c", `touch ${m}`],
        ["fish", "-C", `touch ${m}`, "x.fish"],
        ["fish", `--init-command=touch ${m}`, "x.fish"],
        ["fish", "--init-command", `touch ${m}`, "x.fish"],
        ["bash", "--init-file", "x", "-c", `touch ${m}`],
        ["busybox", "sh", "-c", `touch ${m}`],
        ["busybox", "ash", "-c", `touch ${m}`],
        // The table of interpreter-capable tools.
        ["vim", "-c", `!touch ${m}`, "README.md"],
        ["ex", "-c", `!touch ${m}`, "README.md"],
        ["view", `+!touch ${m}`, "README.md"],
        ["less", `+!touch ${m}`, "README.md"],
        ["tar", "-cf", "a.tar", `--checkpoint-action=exec=touch ${m}`, "."],
        ["tar", "-xf", "a.tar", `--to-command=touch ${m}`],
        ["rsync", "-e", `touch ${m}`, "a", "b:"],
        ["ssh", "host", "touch", m],
        ["scp", "-o", `ProxyCommand=touch ${m}`, "a", "b:"],
        ["scp", "-S", "/tmp/prog", "a", "b:"],
        ["sftp", "-F", "/tmp/cfg", "host"],
        ["git", "-c", "alias.x=!touch m", "x"],
        ["git", "--exec-path=/tmp", "status"],
        ["make", "SHELL=/tmp/evil", "all"],
        ["make", ".SHELLFLAGS=-c touch m", "all"],
        ["make", "--eval", `x:;touch ${m}`],
        ["npm", "exec", "cowsay"],
        ["npm", "--script-shell=/tmp/evil", "test"],
        ["zip", "-T", "-TT", `touch ${m}`, "a.zip", "README.md"],
        ["zip", `--unzip-command=touch ${m}`, "-T", "a.zip", "README.md"],
        ["tcpdump", "-z", "/tmp/evil", "-w", "x.pcap"],
        ["gdb", "-ex", `shell touch ${m}`],
        ["timeout", "5", "sed", "-n", `1e touch ${m}`, "README.md"],
        ["env", "awk", `BEGIN{system("x")}`],
      ];
      for (const argv of bad) expect(savedCommandArgvProblem(argv, ctx), argv.join(" ")).not.toBeNull();
      // Without a workspace context a script FILE cannot be judged, so it is refused.
      expect(savedCommandArgvProblem(["awk", "-f", path.join(root, "evil.awk").replace("evil", "ok")])).not.toBeNull();

      fs.writeFileSync(path.join(root, "ok.awk"), "{ print $1 }\n");
      fs.writeFileSync(path.join(root, "ok.sed"), "s/a/b/g\n");
      const good: string[][] = [
        ["sed", "--sandbox", "-n", "1p", "README.md"],
        ["sed", "--sandbox", "s/fixture/demo/g", "README.md"],
        ["sed", "--sandbox", "-n", "/e/p", "README.md"],
        ["sed", "--sandbox", "-f", path.join(root, "ok.sed"), "README.md"],
        ["awk", "{print $1}", "README.md"],
        ["awk", "-F:", "-v", "x=1", "{print $1, x}", "README.md"],
        ["awk", "-f", path.join(root, "ok.awk"), "README.md"],
        ["gawk", "-e", "{print}", "README.md"],
        ["fish", "script.fish"],
        ["zsh", "script.zsh"],
        ["git", "log", "-1"],
        ["make", "test"],
        ["make", "CC=gcc", "all"],
        ["tar", "-cf", "a.tar", "README.md"],
        ["npm", "test"],
        ["zip", "a.zip", "README.md"],
      ];
      for (const argv of good) expect(savedCommandArgvProblem(argv, ctx), argv.join(" ")).toBeNull();
    } finally {
      fs.rmSync(outside, { force: true });
    }
  });

  it("the CLI panel and saved commands refuse the reviewer's escapes; nothing runs", async () => {
    h = await startHarness("vs-w6r-route-");
    const m = path.join(h.fx.root, "ran.txt");
    fs.writeFileSync(path.join(h.fx.root, "ok.awk"), "{ print }\n");
    const bad: string[][] = [
      ["sed", "-n", `1e touch ${m}`, "README.md"],
      ["sed", `s/.*/touch ${m}/e`, "README.md"],
      ["gawk", `--source=BEGIN{system("touch ${m}")}`, "/dev/null"],
      ["gawk", "-f", path.join(h.fx.root, "ok.awk"), "-e", `BEGIN{system("touch ${m}")}`],
      ["awk", "-f", path.join(h.fx.root, "ok.awk"), "-e", `BEGIN{system("touch ${m}")}`, "/dev/null"],
      ["fish", `--command=touch ${m}`, "x"],
    ];
    for (const argv of bad) expect((await run(h, { argv, cwd: h.fx.repo })).status, argv.join(" ")).toBe(403);
    // A programs allowlist naming sed/awk does not let them through.
    h.ctx.config.cliPanel = { ...h.ctx.config.cliPanel, programs: ["sed", "awk", "gawk"] };
    for (const argv of bad.slice(0, 5)) expect((await run(h, { argv, cwd: h.fx.repo })).status, argv.join(" ")).toBe(403);
    // Saved commands share the rule.
    fs.writeFileSync(path.join(h.home, "commands.json"), JSON.stringify(bad.map((argv, i) => ({ id: `c${i}`, argv }))));
    for (let i = 0; i < bad.length; i++) expect((await h.api("POST", `/commands/c${i}/run`, { confirm: true })).status, bad[i]!.join(" ")).toBe(403);
    await new Promise((r) => setTimeout(r, 200));
    expect(fs.existsSync(m)).toBe(false);
    // The safe forms still run.
    h.ctx.config.cliPanel = { ...h.ctx.config.cliPanel, programs: [] };
    const ok = await run(h, { argv: ["awk", "{print $1}", "README.md"], cwd: h.fx.repo });
    expect(ok.status).toBe(200);
    expect(out(ok)).toMatch(/#/);
  });
});

describe("MAJOR-2: git status for the Command Centre keeps rules 1-4; the config allowlist is for user-run git", () => {
  const COMMON = [
    '[branch "main"]\n\tvscode-merge-base = origin/main\n',
    '[remote "origin"]\n\turl = https://example.com/r.git\n\tgh-resolved = base\n',
    "[commit]\n\tgpgsign = false\n",
    "[user]\n\tsigningkey = ABCDEF\n",
    "[gpg]\n\tformat = ssh\n",
    "[http]\n\tsslVerify = true\n\tpostBuffer = 524288000\n",
    '[http "https://example.com"]\n\tsslVerify = true\n',
  ].join("");

  it("a repo with the common keys shows a normal status card and a user-run git log runs", async () => {
    h = await startHarness("vs-w6r-git-");
    fs.appendFileSync(path.join(h.fx.repo, ".git", "config"), COMMON);
    expect((await h.api("POST", "/config/home", { sync: { repos: [h.fx.repo] } })).status).toBe(200);
    const snap = await h.api<CommandCentreSnapshot>("GET", "/command-centre/snapshot");
    const sync = snap.body.domains.find((d) => d.id === "sync")!;
    expect(sync.tone, JSON.stringify(sync)).toBe("ok");
    const gl = await run(h, { argv: ["git", "log", "-1"], cwd: h.fx.repo });
    expect(gl.status, String(gl.body["reason"])).toBe(200);
  });

  it("guardedGitStatus is rules 1-4 only: an alias does not refuse the card, but user-run git refuses it", async () => {
    h = await startHarness("vs-w6r-git2-");
    fs.appendFileSync(path.join(h.fx.repo, ".git", "config"), "[alias]\n\tst = status\n");
    const st = await guardedGitStatus(h.fx.repo, [h.fx.root]);
    expect(st.dirty).toBe(0);
    const r = await run(h, { argv: ["git", "log", "-1"], cwd: h.fx.repo });
    expect(r.status).toBe(403);
    expect(String(r.body["reason"])).toMatch(/alias/);
  });

  it("user-run git refuses http proxy and extraheader keys", async () => {
    h = await startHarness("vs-w6r-git3-");
    const cfg = path.join(h.fx.repo, ".git", "config");
    const clean = fs.readFileSync(cfg, "utf8");
    for (const planted of ["[http]\n\tproxy = http://127.0.0.1:9\n", '[http "https://example.com"]\n\tproxyAuthMethod = basic\n', "[http]\n\textraHeader = Authorization: x\n", '[http "https://example.com"]\n\textraheader = X: y\n']) {
      fs.writeFileSync(cfg, clean + planted);
      const r = await run(h, { argv: ["git", "log", "-1"], cwd: h.fx.repo });
      expect(r.status, planted).toBe(403);
    }
  });
});

describe("m1: a service's process group is tracked past its launcher", () => {
  // Windows has no POSIX process group for a launcher's child to stay in.
  it.skipIf(process.platform === "win32")("a launcher that leaves a child serving the port: still running, Stop works, the group is tracked until it is gone", async () => {
    h = await startHarness("vs-w6r-group-");
    const port = await freePort();
    const child = path.join(h.fx.root, "child.mjs");
    fs.writeFileSync(child, ['import net from "node:net";', "net.createServer((c) => c.end()).listen(Number(process.argv[2]), \"127.0.0.1\");", 'process.on("SIGTERM", () => process.exit(0));'].join("\n"));
    const launcher = path.join(h.fx.root, "launch.mjs");
    // Spawns the server in the SAME process group, then exits at once.
    fs.writeFileSync(launcher, [`import { spawn } from "node:child_process";`, `spawn(process.execPath, [${JSON.stringify(child)}, process.argv[2]], { stdio: "ignore" }).unref();`, "console.log('launched');"].join("\n"));
    fs.writeFileSync(path.join(h.home, "services.json"), JSON.stringify([{ id: "bg", port, argv: ["node", launcher, String(port)] }]));
    const started = await h.api<{ pid: number }>("POST", "/services/bg/start", {});
    expect(started.status).toBe(200);
    await waitFor(async () => {
      const s = (await h!.api<{ services: ServiceView[] }>("GET", "/services")).body.services[0]!;
      return s.online ? true : undefined;
    }, 8000);
    // The launcher has exited; its group (the server) has not.
    await waitFor(async () => ((await h!.api<{ running: boolean; exitCode?: number | null }>("GET", "/services/bg/log")).body.exitCode === 0 ? true : undefined), 8000);
    const view = (await h.api<{ services: ServiceView[] }>("GET", "/services")).body.services[0]!;
    expect(view.running).toBe(true);
    expect(trackedChildren()).toContain(started.body.pid);
    expect((await h.api("POST", "/services/bg/stop", {})).status).toBe(200);
    await waitFor(async () => (!(await h!.api<{ services: ServiceView[] }>("GET", "/services")).body.services[0]!.online ? true : undefined), 8000);
    await waitFor(async () => (!trackedChildren().includes(started.body.pid) ? true : undefined), 8000);
  });
});

describe("m2: a Services launch of an agent CLI is charged to the ledger", () => {
  it("a priced agent launcher writes one cli-run row", async () => {
    h = await startHarness("vs-w6r-ledger-", { config: { budget: { mode: "block", monthlyUsd: 5, engineRunUsd: { "antigravity-cli": 0.1 } } } });
    fs.writeFileSync(path.join(h.home, "services.json"), JSON.stringify([{ id: "agent", port: await freePort(), argv: ["agy", "--version"] }]));
    expect((await h.api("POST", "/services/agent/start", {})).status).toBe(200);
    const rows = fs.readFileSync(studioPaths(h.home).usageLedgerJsonl, "utf8").split("\n").filter((l) => l.includes("cli-run"));
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0]!)).toMatchObject({ what: "cli-run", model: "engine:antigravity-cli", costUsd: 0.1 });
  });
});

describe("m3: shell strings naming an agent CLI", () => {
  it("normalizes quoting and honours binaryPath overrides", () => {
    for (const s of ["cl''aude -p hi", 'cl""aude -p hi', "c\\laude -p hi", "'claude' -p hi", "x; \"kiro-cli\" chat", "co$()dex exec", "a${}gy"]) expect(shellAgentEngine(s), s).toBeDefined();
    expect(shellAgentEngine("/opt/tools/my-agent --go", { claude: { binaryPath: "/opt/tools/my-agent" } })).toBe("claude-code");
    expect(shellAgentEngine("my-agent --go", { claude: { binaryPath: "/opt/tools/my-agent" } })).toBe("claude-code");
    expect(shellAgentEngine("echo hello && ls")).toBeUndefined();
    // A retired agent CLI that is still installed stays metered.
    expect(shellAgentEngine("gemini -p hi")).toBe("gemini-cli");
    expect(shellAgentEngine("gem${}ini -p hi")).toBe("gemini-cli");
    expect(agentCliEngine(["gemini", "-p", "hi"])).toBe("gemini-cli");
    expect(agentCliEngine(["env", "TZ=UTC", "gemini", "-p", "hi"])).toBe("gemini-cli");
    expect(agentCliEngine(["node", "script.js"])).toBeUndefined();
  });

  it("a blocking budget refuses an obfuscated agent shell string", async () => {
    h = await startHarness("vs-w6r-shell-", { config: { budget: { mode: "block", monthlyUsd: 5 }, cliPanel: { allowShell: true } } });
    const a = (await run(h, { shell: "cl''aude -p hi" })).body["approval"] as { id: string };
    expect((await run(h, { approval: a.id })).status).toBe(402);
  });
});

describe("m4: redaction across the flush boundary and the log tail", () => {
  it("a token straddling the 4 KB flush of a newline-free line is redacted", async () => {
    h = await startHarness("vs-w6r-redact-", { config: KEY_CONFIG });
    const script = path.join(h.fx.root, "long.mjs");
    // 4090 filler bytes, then the token, then more filler, with no newline at all.
    fs.writeFileSync(script, "process.stdout.write('w'.repeat(4090) + process.argv[2] + 'y'.repeat(9000));\n");
    const r = await run(h, { argv: ["node", script, KEY] });
    expect(r.status).toBe(200);
    const text = out(r);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(KEY.slice(6));
    expect(text).not.toContain(KEY.slice(0, 6));
    expect(text).toContain("[redacted]");
    // Nothing else is lost.
    expect(text.replace("[redacted]", "")).toBe("w".repeat(4090) + "y".repeat(9000));
  });

  it("the Services log tail never starts mid-secret, and hides an unfinished last line while running", async () => {
    h = await startHarness("vs-w6r-tail-", { config: KEY_CONFIG });
    const port = await freePort();
    const script = path.join(h.fx.root, "spew.mjs");
    // The last 64 KB of output start 20 characters into the token, and end on a partial token with no newline.
    fs.writeFileSync(
      script,
      [
        'import net from "node:net";',
        "const t = process.argv[3];",
        "const pend = 'pending ' + t.slice(0, 40);",
        "const sLen = 65536 - (t.length - 20) - pend.length;",
        "let s = '\\n';",
        "while (s.length + 100 <= sLen - 1) s += 'y'.repeat(99) + '\\n';",
        "s += 'z'.repeat(sLen - 1 - s.length) + '\\n';",
        "process.stdout.write('x'.repeat(5000) + t.slice(0, 30));",
        "process.stdout.write(t.slice(30) + s);",
        "process.stdout.write(pend);",
        "net.createServer((c) => c.end()).listen(Number(process.argv[2]), '127.0.0.1');",
        "process.on('SIGTERM', () => process.exit(0));",
      ].join("\n"),
    );
    fs.writeFileSync(path.join(h.home, "services.json"), JSON.stringify([{ id: "spew", port, argv: ["node", script, String(port), KEY] }]));
    expect((await h.api("POST", "/services/spew/start", {})).status).toBe(200);
    const log = await waitFor(async () => {
      const r = await h!.api<{ output: string }>("GET", "/services/spew/log");
      return r.body.output.includes("z") ? r.body.output : undefined;
    }, 8000);
    expect(log).not.toContain(KEY.slice(20, 50));
    expect(log).not.toContain(KEY.slice(40));
    expect(log).not.toContain("pending");
    expect(log).toContain("yyyy");
  });
});
