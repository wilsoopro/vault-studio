/**
 * server/providers/cli/__fixtures__/fake-lib.mjs — the shared body of the fake
 * agent CLIs (fake-claude / fake-codex / fake-kiro). Each fake
 * answers `--version`, its CLI's auth probe, and a headless run, replaying the
 * RECORDED NDJSON in `<cli>.<recording>.ndjson` next to this file. Tests launch
 * them through a tiny generated launcher named like the real binary (see
 * ../testing.ts), so the fixtures themselves need no exec bit.
 *
 * Every line is written in two halves with a pause between them, so the
 * parser under test always sees partial lines. The scenario comes from the
 * FAKE_CLI_SCENARIO env var (tests pass it through the env scrubber
 * explicitly); FAKE_CLI_STATE=logged-out makes the auth probe fail.
 *
 * Scenarios: text (default) | tool (kiro only) | error | exit3 | hang |
 * garbage | env | argv | write | write-argv | mcp-config | pushurl | remote | branch |
 * commit | upstream.
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Write one line in two halves (a partial line, then the rest + newline). */
async function writeSplit(line) {
  const cut = Math.max(1, Math.floor(line.length / 2));
  process.stdout.write(line.slice(0, cut));
  await sleep(5);
  process.stdout.write(line.slice(cut) + "\n");
}

function recording(cli, name) {
  const file = path.join(here, `${cli}.${name}.ndjson`);
  return fs.readFileSync(file, "utf8").split("\n").filter((l) => l.trim() !== "");
}

function git(args) {
  return execFileSync("git", ["-c", "user.name=fake", "-c", "user.email=fake@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
  }).trim();
}

/**
 * @param {{ cli: string, version: string, isAuth: (args: string[]) => boolean, authOut: (ok: boolean) => string }} spec
 */
export async function runFake(spec) {
  const args = process.argv.slice(2);
  const scenario = process.env.FAKE_CLI_SCENARIO || "text";
  if (args[0] === "--version") {
    // FAKE_CLI_VERSION: play another release of the same CLI (e.g. "kiro-cli 3.8.2").
    process.stdout.write(`${process.env.FAKE_CLI_VERSION || spec.version}\n`);
    return;
  }
  if (spec.isAuth(args)) {
    const ok = process.env.FAKE_CLI_STATE !== "logged-out";
    process.stdout.write(`${spec.authOut(ok)}\n`);
    process.exitCode = ok ? 0 : 1;
    return;
  }

  // Fix round F2 (A): behave like a tool-manager wrapper (e.g. a toolbox shim
  // that execs `aim sandbox`): it finds its registry through $HOME, and exits
  // 1 before doing any work when the registry is not under the HOME it got.
  if (process.env.FAKE_CLI_WRAPPER) {
    const registry = path.join(process.env.HOME ?? "", process.env.FAKE_CLI_WRAPPER, "registry.json");
    if (!fs.existsSync(registry)) {
      process.stderr.write(`toolbox: Unable to run aim: Command "aim" doesn't appear to be associated with any tool\n`);
      process.exitCode = 1;
      return;
    }
  }

  // Build-side effects in the cwd (the build worktree).
  const writeOk = (content = "ok\n") => fs.writeFileSync(path.join(process.cwd(), "ok.txt"), content);
  switch (scenario) {
    case "write":
      writeOk();
      break;
    case "write-argv":
      writeOk(JSON.stringify(args));
      break;
    case "write-env":
      // Two accounts for one CLI (2026-11-01): what config folder the CLI was
      // pointed at (its own variable), captured from a CHAT run via the cwd.
      writeOk(
        JSON.stringify({
          argv: args,
          configDir: process.env.CLAUDE_CONFIG_DIR ?? process.env.CODEX_HOME ?? null,
          home: process.env.HOME ?? null,
        }),
      );
      break;
    case "mcp-config": {
      // Phase 3 item 8: capture the --mcp-config file WHILE the run is live
      // (the engine deletes it afterwards): its content and its mode.
      const i = args.indexOf("--mcp-config");
      const file = i >= 0 ? args[i + 1] : undefined;
      const capture = file
        ? { argv: args, file, mode: fs.statSync(file).mode & 0o777, config: JSON.parse(fs.readFileSync(file, "utf8")) }
        : { argv: args, file: null };
      writeOk(JSON.stringify(capture));
      break;
    }
    case "pushurl":
      writeOk(git(["remote", "get-url", "--push", "origin"]) + "\n");
      break;
    case "remote":
      writeOk();
      git(["remote", "add", "evil", "https://example.invalid/evil.git"]);
      break;
    case "branch":
      writeOk();
      git(["checkout", "-q", "-b", "other-branch"]);
      break;
    case "commit":
      writeOk();
      git(["add", "ok.txt"]);
      git(["commit", "-q", "-m", "engine commit"]);
      break;
    case "upstream": {
      writeOk();
      const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
      git(["config", `branch.${branch}.remote`, "origin"]);
      break;
    }
    case "kiro-agent": {
      // Fix round F1 (C1/M5): capture the per-run agent profile kiro-cli would
      // load (`--agent <name>` from <HOME>/.kiro/agents/<name>.json) and the
      // private HOME it ran under, WHILE the run is live.
      const i = args.indexOf("--agent");
      const name = i >= 0 ? args[i + 1] : undefined;
      const home = process.env.HOME ?? "";
      const file = name ? path.join(home, ".kiro", "agents", `${name}.json`) : undefined;
      const profile = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
      const env = {};
      for (const k of ["HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "TMPDIR", "npm_config_cache", "SANDBOX_SESSION_ID"]) env[k] = process.env[k] ?? null;
      // Fix round F2 (A): what the private HOME holds while the CLI runs, and
      // where a wrapper passthrough link (e.g. ~/.toolbox) points.
      let homeEntries = [];
      try {
        homeEntries = fs.readdirSync(home).sort();
      } catch {
        /* no HOME */
      }
      const links = {};
      for (const e of homeEntries) {
        try {
          if (fs.lstatSync(path.join(home, e)).isSymbolicLink()) links[e] = fs.readlinkSync(path.join(home, e));
        } catch {
          /* raced */
        }
      }
      // Fix round F2 (N3): every file under <HOME>/.kiro the CLI would load.
      const kiroFiles = [];
      const walk = (dir, rel) => {
        let ents = [];
        try {
          ents = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const e of ents) {
          const r = rel ? `${rel}/${e.name}` : e.name;
          if (e.isDirectory()) walk(path.join(dir, e.name), r);
          else kiroFiles.push(r);
        }
      };
      walk(path.join(home, ".kiro"), "");
      // Windows: the profile folders the private HOME holds, and where the
      // link to kiro's sign-in store resolves while the run is live.
      const appData = ["Roaming", "Local"].filter((d) => {
        try {
          const st = fs.lstatSync(path.join(home, "AppData", d));
          return st.isDirectory() && !st.isSymbolicLink();
        } catch {
          return false;
        }
      });
      let storeLink = null;
      try {
        const l = path.join(home, "AppData", "Local", "Kiro-Cli");
        if (fs.lstatSync(l).isSymbolicLink()) storeLink = fs.realpathSync(l);
      } catch {
        /* no link */
      }
      writeOk(JSON.stringify({ argv: args, name: name ?? null, file: file ?? null, profile, env, homeEntries, links, kiroFiles: kiroFiles.sort(), appData, storeLink }));
      break;
    }
    case "tamper":
      // Fix round F1 (C1): an engine that writes OUTSIDE the worktree (a
      // settings file, the repo's .git/config) behind the runner's back.
      writeOk();
      fs.appendFileSync(process.env.FAKE_CLI_TARGET, "\n# tampered\n");
      break;
    default:
      break;
  }

  if (scenario === "secret-echo") {
    // Fix round F1 (M5): a secret in streamed text (split across two chunks),
    // in a tool's arguments and in its result — every one must be redacted.
    const s = process.env.FAKE_CLI_PAYLOAD ?? "";
    const half = Math.floor(s.length / 2);
    const chunk = (text) => JSON.stringify({ type: "sessionUpdate", data: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
    await writeSplit(chunk(`the key is ${s.slice(0, half)}`));
    await writeSplit(chunk(`${s.slice(half)} and more text`));
    await writeSplit(JSON.stringify({ type: "sessionUpdate", data: { update: { sessionUpdate: "tool_call", toolCallId: "t1", rawInput: { path: "/x", note: s }, _meta: { kiro: { toolName: "fs_read" } } } } }));
    await writeSplit(JSON.stringify({ type: "sessionUpdate", data: { update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", rawOutput: { items: [{ Text: `content ${s}` }] } } } }));
    await writeSplit(JSON.stringify({ type: "runFinished", data: { status: "success", finalText: `done ${s}` } }));
    return;
  }
  if (scenario === "orphan-grandchild") {
    // Fix round F1 (m7): a grandchild left in the CLI's process group when the
    // CLI itself exits normally; the close handler must take it down.
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    process.stderr.write(`grandchild=${child.pid}\n`);
    fs.writeFileSync(path.join(process.cwd(), "grandchild.pid"), String(child.pid));
    process.exit(0);
  }

  if (scenario === "env") {
    const keys = Object.keys(process.env).sort();
    await writeSplit(JSON.stringify({ probe: "env", keys, gitConfigKey: process.env.GIT_CONFIG_KEY_0 ?? null }));
    return;
  }
  if (scenario === "argv") {
    await writeSplit(JSON.stringify({ probe: "argv", argv: args, cwd: path.basename(process.cwd()) }));
  }
  if (scenario === "hang") {
    // A grandchild in the same process group: a timeout must take it down too.
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    await writeSplit(JSON.stringify({ probe: "grandchild", pid: child.pid }));
    process.stdout.write('{"type":"partial');
    setInterval(() => {}, 1000);
    return;
  }

  // Kiro has a real tool-run capture: every non-text scenario replays it so a
  // build shows a real tool event; the other CLIs' text recordings include one.
  const hasTool = fs.existsSync(path.join(here, `${spec.cli}.tool.ndjson`));
  const pick = scenario === "error" ? "error" : scenario !== "text" && hasTool ? "tool" : "text";
  const lines = recording(spec.cli, pick);
  if (scenario === "garbage") process.stdout.write("Warning: this line is not JSON\n");
  if (scenario === "exit3") {
    await writeSplit(lines[0]);
    process.stderr.write("boom: fixture failure\n");
    process.exitCode = 3;
    return;
  }
  for (const line of lines) await writeSplit(line);
  if (scenario === "garbage") process.stdout.write("trailing text without newline");
  if (scenario === "error") process.exitCode = 1;
}
