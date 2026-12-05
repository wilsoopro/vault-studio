/**
 * server/argv-gate.ts — the one refusal check for an argv the user runs by
 * hand (wave 6: the service launcher #19 and the CLI panel #20). The first
 * three layers are the ones saved commands (wave 4) pass, in the same order:
 *
 *  1. The approval engine's DENYLIST on its own (rm -rf of / or ~, mkfs, dd
 *     to a device, shutdown, curl|sh, force push, and any command naming the
 *     data home or the token file). It refuses in every mode, an active YOLO
 *     grant included, and never auto-approves or audits (the caller audits the
 *     human's click, once).
 *  2. The argv typo guard (builds/verify.ts checkArgvDenied).
 *  3. The saved-command argv rule (commands-argv.ts): no shell or inline
 *     interpreter behind any chain of launchers, no find -exec, no git -c,
 *     no privilege escalation.
 *
 * Wave 6 self-review adds three, each judged over the WHOLE launcher chain
 * (commands-argv.ts launcherChain), so `timeout 5 env X=1 <prog>` is judged
 * as `<prog>` too:
 *
 *  4. An optional program ALLOWLIST: every program in the chain must be on it.
 *  5. `env VAR=value` assignments are an ALLOWLIST of plain settings (PORT,
 *     NODE_ENV, TZ, LANG/LC_*, …). Anything else could hand a program inline
 *     code without a shell: GIT_CONFIG_* (an alias, pager or filter), LD_* /
 *     DYLD_* (a library), NODE_OPTIONS (`--import data:` code), BASH_ENV,
 *     PAGER/EDITOR, PYTHON*, PERL5*, … — a denylist would always miss one.
 *  6. GIT: a git anywhere in the chain may not take -C / --git-dir /
 *     --work-tree / --exec-path / --namespace (the folder is the cwd field),
 *     and the repo git would find from the cwd must pass the sync guard's
 *     repo rules (sync-guard.ts checkRepoSafe: git dir inside the workspace
 *     roots; no filter, fsmonitor, hooksPath, sshCommand, textconv, ext::
 *     or outside include in its own config; no filter= in its attributes).
 *     So a filter an agent planted in .git/config or .gitattributes can never
 *     run because the user typed `git status`. The repo's own config must
 *     also pass an ALLOWLIST of plain keys (sync-guard.ts
 *     repoConfigKeyAllowed: no alias, pager, editor, credential helper, …).
 *     The user's own global git config is theirs and is read as usual.
 *  7. Options that carry a command STRING (the argv form of `sh -c`): git is
 *     limited to an allowlist of subcommands without their command options
 *     (rebase --exec, bisect run, submodule foreach, grep -O, …). Every
 *     other interpreter-capable tool (sed without --sandbox or with e /
 *     s///e, awk sources with system / pipes / getline, npm exec, make
 *     --eval / SHELL=, tar --to-command, rsync -e, scp -o, editors, pagers,
 *     debuggers, …) is judged by the shared table in commands-argv.ts in
 *     layer 3 (wave 6 review MAJOR-1), so saved commands get it too.
 *  8. A shell or interpreter handed inline code as a plain argument of ANY
 *     program (`docker run img sh -c …`), not only behind a known launcher.
 *
 * Every run also gets USER_RUN_GIT_ENV: hooks, fsmonitor and ext:: are off
 * for any git it starts, at any depth.
 *
 * Honest limit: a script FILE or a build tool (`npm test`, `make`, a
 * package.json script) runs the user's own code, the same trust as typing
 * it in a terminal; this gate does not judge what those files do.
 *
 * Returns the reason for a refusal, or null. Never throws.
 */
import fs from "node:fs";
import path from "node:path";
import type { ApprovalEngine } from "./approval/engine.js";
import { checkArgvDenied } from "./builds/verify.js";
import { hasOption, launcherChain, programName, savedCommandArgvProblem } from "./commands-argv.js";
import { checkRepoSafe, realpathSafe } from "./sync-guard.js";
import { CLI_ADAPTERS, RETIRED_AGENT_PROGRAMS } from "./providers/cli/adapters.js";

/** The env names an `env VAR=value` launcher may set (rule 5). Exact names, plus LC_*. */
const SAFE_ENV_NAMES = new Set(["PORT", "HOST", "NODE_ENV", "CI", "TZ", "LANG", "LANGUAGE", "NO_COLOR", "FORCE_COLOR", "CLICOLOR", "TERM", "COLUMNS", "LINES", "DEBUG", "LOG_LEVEL", "VERBOSE"]);

/** git options that point it at another repo, work tree or program folder (rule 6). */
const GIT_RELOCATE = /^(-C|--git-dir|--work-tree|--exec-path|--namespace|--super-prefix)(=|$)|^-C./;

/**
 * Rule 7: the git subcommands a user-run git may use (an ALLOWLIST: a new or
 * rare subcommand that runs a helper is refused until someone decides it is
 * safe), and the options of those that would carry a command string.
 */
const GIT_SUBCOMMANDS = new Set([
  "status", "log", "show", "diff", "branch", "checkout", "switch", "restore", "add", "rm", "mv", "commit", "reset", "stash", "tag",
  "fetch", "pull", "merge", "rebase", "cherry-pick", "revert", "remote", "rev-parse", "rev-list", "ls-files", "ls-tree", "ls-remote",
  "grep", "blame", "describe", "shortlog", "reflog", "show-ref", "cat-file", "count-objects", "worktree", "init", "clone", "clean",
  "bisect", "submodule", "notes", "range-diff", "whatchanged", "version", "format-patch", "apply", "am", "gc", "fsck", "prune", "sparse-checkout",
]);
/** Per-subcommand options (exact, `--opt=…`, or a short flag) that take a command to run. */
const GIT_COMMAND_OPTIONS: Record<string, { long: readonly string[]; short: string; positional?: readonly string[] }> = {
  rebase: { long: ["--exec"], short: "x" },
  grep: { long: ["--open-files-in-pager"], short: "O" },
  bisect: { long: [], short: "", positional: ["run"] },
  am: { long: [], short: "" },
  "cherry-pick": { long: [], short: "" },
  // -c / --config / --template write config or hooks into the NEW repo, which its own checkout then reads.
  clone: { long: ["--config", "--template", "--separate-git-dir"], short: "c" },
  init: { long: ["--template", "--separate-git-dir"], short: "" },
  submodule: { long: [], short: "", positional: ["foreach"] },
};

/** Rule 7 for one command of the chain, or null. */
function commandOptionProblem(cmd: readonly string[]): string | null {
  const prog = programName(cmd[0] ?? "");
  const args = cmd.slice(1);
  if (prog === "git") {
    let i = 0;
    while (i < args.length && args[i]!.startsWith("-")) i++;
    const sub = args[i];
    if (sub === undefined) return null;
    if (!GIT_SUBCOMMANDS.has(sub)) return `git ${sub} is not one of the git commands allowed here`;
    const spec = GIT_COMMAND_OPTIONS[sub];
    const rest = args.slice(i + 1);
    if (spec) {
      const bad = hasOption(rest, spec.long, spec.short);
      if (bad) return `git ${sub} ${bad} runs a command`;
      const pos = rest.find((a) => spec.positional?.includes(a));
      if (pos) return `git ${sub} ${pos} runs a command`;
    }
    if (sub === "rebase" && rest.some((a) => a === "-i" || a === "--interactive" || /^-[a-z]*i/.test(a))) return "git rebase -i needs an editor (a terminal)";
    return null;
  }
  // Review MAJOR-1: every other interpreter-capable tool (npm exec, make
  // --eval, tar --to-command, sed, awk, editors, pagers, …) is judged by the
  // shared table in commands-argv.ts (rule 3), so saved commands get it too.
  return null;
}

/**
 * Rule 8: a shell or interpreter given inline code as a plain ARGUMENT of
 * any program (`docker run img sh -c …`, `kubectl exec pod -- bash -c …`),
 * not only behind a known launcher. Strict on purpose: it may refuse an odd
 * but harmless argv (`grep sh -c notes.txt`).
 */
function nestedShellProblem(cmd: readonly string[]): string | null {
  for (let i = 1; i < cmd.length; i++) {
    const p = programName(cmd[i]!);
    if (!/^(sh|bash|zsh|dash|ksh|mksh|fish|csh|tcsh|ash|busybox|cmd|pwsh|powershell|python3|python|node|perl|ruby|php|lua|deno|bun|osascript|rscript)$/.test(p)) continue;
    const problem = savedCommandArgvProblem(cmd.slice(i));
    if (problem && /inline|-c|stdin|-Command|eval|with no script/i.test(problem)) return `${programName(cmd[0] ?? "")} is handed ${problem}`;
  }
  return null;
}

/**
 * The env every user-run argv gets on top of the scrubbed env (wave 6
 * self-review): git config given through GIT_CONFIG_COUNT has command-line
 * priority, so no hook in .git/hooks, no fsmonitor and no ext:: transport
 * runs for any git the argv starts, at any depth (a build tool's own git
 * calls included). The user's global config is otherwise read as usual.
 */
export const USER_RUN_GIT_ENV: Readonly<Record<string, string>> = {
  GIT_CONFIG_COUNT: "3",
  GIT_CONFIG_KEY_0: "core.hooksPath",
  GIT_CONFIG_VALUE_0: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_CONFIG_KEY_1: "core.fsmonitor",
  GIT_CONFIG_VALUE_1: "false",
  GIT_CONFIG_KEY_2: "protocol.ext.allow",
  GIT_CONFIG_VALUE_2: "never",
  GIT_TERMINAL_PROMPT: "0",
};

export interface ArgvGateOptions {
  engine: ApprovalEngine;
  /** The (realpath) working folder the argv will run in. */
  cwd: string;
  callId: string;
  /** The workspace roots (rule 6: the repo's git dir must sit inside one). */
  roots: readonly string[];
  /** Rule 4: when non-empty, every program in the launcher chain must be listed (bare names). */
  programs?: readonly string[];
}

/** The folder holding the `.git` that git would use from `cwd`, or undefined (not in a repo). */
function findRepo(cwd: string): string | undefined {
  let dir = cwd;
  for (;;) {
    try {
      fs.lstatSync(path.join(dir, ".git"));
      return dir;
    } catch {
      /* not here: keep walking up */
    }
    const up = path.dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/**
 * Rebase onto wave 5 (c6f6ed8): an agent CLI (Claude Code, Codex, Antigravity,
 * Kiro) anywhere in the launcher chain makes model calls the server cannot
 * meter, exactly like a CLI build engine. Its engine id (claude-code,
 * codex-cli, antigravity-cli, kiro-cli) is returned so the caller can pass the
 * usage budget gate (`what: "cli-run"`, priced by budget.engineRunUsd, else
 * refused in block mode unless allowUnpriced) and charge one run to the
 * ledger. Matched by program name, and by the basename of a configured
 * binaryPath override. A retired agent CLI (Gemini, engine id gemini-cli)
 * is still matched by program name. Every other program makes no model call
 * and is not gated.
 */
export function agentCliEngine(argv: readonly string[], binaryPaths: Readonly<Record<string, { binaryPath?: string } | undefined>> = {}): string | undefined {
  const byProgram = new Map<string, string>();
  // A retired agent CLI that is still installed is metered like the rest.
  for (const r of RETIRED_AGENT_PROGRAMS) byProgram.set(programName(r.program), r.engineId);
  for (const [id, a] of Object.entries(CLI_ADAPTERS)) {
    byProgram.set(programName(a.program), a.engineId);
    const bp = binaryPaths[id]?.binaryPath;
    if (bp) byProgram.set(programName(bp), a.engineId);
  }
  for (const c of launcherChain(argv).chain) {
    const hit = byProgram.get(programName(c[0] ?? ""));
    if (hit) return hit;
  }
  return undefined;
}

export async function argvRefusal(argv: readonly string[], opts: ArgvGateOptions): Promise<string | null> {
  if (argv.length === 0 || !argv[0]) return "empty argv";
  // 1. The denylist judges a command LINE; each arg joined by a space still
  //    matches every rule (see commands.ts denylistLine for the honest limit).
  const deny = opts.engine.denylisted({ id: opts.callId, name: "shell", args: { command: argv.join(" ") } });
  if (deny.denied) return deny.reason ?? "denylist";
  // 2. The typo guard.
  const typo = checkArgvDenied(argv, { cwd: opts.cwd });
  if (typo.denied) return `typo guard: ${typo.reason ?? "refused"}`;
  // 3. The saved-command argv rule, with the folder and roots so a script
  //    file it names (awk -f, sed -f) is read and judged (review MAJOR-1).
  const rule = savedCommandArgvProblem(argv, { cwd: opts.cwd, roots: opts.roots });
  if (rule) return `argv rule: ${rule}`;

  const { chain, assignments } = launcherChain(argv);
  const programs = chain.map((c) => programName(c[0] ?? ""));
  // 4. The program allowlist, over every program the chain runs.
  if (opts.programs && opts.programs.length > 0) {
    const allowed = new Set(opts.programs.map((p) => p.toLowerCase()));
    const missing = programs.find((p) => !allowed.has(p));
    if (missing) return `"${missing}" is not in the program allowlist (${opts.programs.join(", ")})`;
  }
  // 5. env assignments: an allowlist of plain settings.
  for (const a of assignments) {
    const name = a.slice(0, a.indexOf("="));
    if (!SAFE_ENV_NAMES.has(name) && !/^LC_[A-Z]+$/.test(name)) return `env may not set ${name} here (only plain settings such as PORT, NODE_ENV, TZ or LANG): it could hand the program code to run`;
  }
  // 7. Options that carry a command string, and 8. a shell handed inline code as an argument, for every command in the chain.
  for (const c of chain) {
    const p = commandOptionProblem(c) ?? nestedShellProblem(c);
    if (p) return `argv rule: ${p}`;
  }
  // 6. git: no relocation, and a repo whose own config/attributes name no program.
  const gits = chain.filter((c) => programName(c[0] ?? "") === "git");
  if (gits.length > 0) {
    for (const g of gits) {
      const bad = g.slice(1).find((a) => GIT_RELOCATE.test(a));
      if (bad) return `git ${bad.split("=")[0]} is not allowed here: set the folder field instead`;
    }
    const repo = findRepo(opts.cwd);
    if (repo) {
      const roots = opts.roots.map((r) => realpathSafe(path.resolve(r)) ?? path.resolve(r));
      try {
        await checkRepoSafe(realpathSafe(repo) ?? repo, roots);
      } catch (err) {
        return `git: the repo at ${repo} is refused: ${(err as Error).message}`;
      }
    }
  }
  return null;
}
