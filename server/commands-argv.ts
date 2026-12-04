/**
 * server/commands-argv.ts — the saved-command argv rule (wave 4 review,
 * MAJOR 2). A saved command may never reach a shell or an inline
 * interpreter, however it is wrapped.
 *
 * The builds' typo guard (builds/verify.ts checkArgvDenied) looks at argv[0]
 * only and says plainly it is not a security boundary. For saved commands
 * this check is: it runs AFTER that guard and the denylist, and refuses
 *
 *  - a shell given an inline string (`sh -c`, `cmd /c`, `powershell
 *    -Command`) or no script file (a shell reading stdin), anywhere after
 *    any chain of LAUNCHERS (env and its VAR=val args, nice, ionice,
 *    timeout, nohup, xargs, stdbuf, time, command, exec, chrt, taskset,
 *    setsid, flock, and a few more), each unwrapped recursively; launchers
 *    that take a command STRING (`env -S`, `flock -c`, `watch`, `script -c`,
 *    `parallel`) are refused outright, and privilege escalation (sudo, doas,
 *    su, pkexec, runas) always;
 *  - `find` / `fd` with an action that runs a program (-exec, -execdir, -ok,
 *    -okdir; -x/--exec, -X/--exec-batch);
 *  - an interpreter (python*, node, deno, bun, perl, ruby, php, lua, Rscript,
 *    osascript, pwsh, powershell) given code inline (-c, -e, --eval, -p,
 *    -r, -E, …) or no script file (code on stdin); `deno eval`; pwsh /
 *    powershell without -File; awk with system(), a pipe or getline from a
 *    command;
 *  - git with `-c` / `--config-env` (an alias or pager there runs a shell)
 *    or an `--upload-pack` / `--receive-pack` / `--exec` program.
 *
 * Unwrapping is done twice, for strictness: a precise per-launcher parse
 * finds the wrapped command, and as a fallback every later argument that
 * NAMES a shell, interpreter, finder or launcher is checked as if a command
 * started there. The second pass may refuse an unusual but harmless argv
 * (`timeout 5 grep sh -c file`); it never lets a wrapped shell through.
 *
 * It does not, and cannot, judge what a script FILE or a build tool
 * (`npm test`, `make`) does: that is the user's own code in their own
 * workspace, the same trust as running it in a terminal.
 */
import fs from "node:fs";
import path from "node:path";
import { isWithin } from "./fs-guard.js";

/**
 * S3 (UI editors): why a command FIELD sent by a form is not an argv array,
 * or undefined when it is one (or absent). A string is a shell command line,
 * and so is a one-element array whose only entry holds whitespace
 * ("npm run dev"): the server never splits or interprets either, so both are
 * refused with the shape that works. Only the shape is judged here; every
 * refusal layer still runs on the array.
 */
export function shellStringProblem(value: unknown, field: string): string | undefined {
  const hint = `${field} must be an argv array (["npm", "run", "dev"]): a program and its arguments, never a shell command line`;
  if (typeof value === "string") return hint;
  if (Array.isArray(value) && value.length === 1 && typeof value[0] === "string" && /\s/.test(value[0].trim())) return hint;
  return undefined;
}

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "fish", "csh", "tcsh", "ash", "busybox", "rbash", "yash", "elvish", "nu", "xonsh"]);
const ESCALATE = new Set(["sudo", "doas", "su", "pkexec", "runas", "run0"]);
/** Launchers whose argument is a command STRING run by a shell. */
const STRING_LAUNCHERS = new Set(["watch", "parallel", "script", "eval", "unbuffer", "ssh"]);
/** Launchers that run the argv after their own options. Value = options that take a value. */
const LAUNCHERS: Record<string, { valued: readonly string[]; positional?: number }> = {
  env: { valued: ["-u", "--unset", "-C", "--chdir", "-a", "--argv0"] },
  nice: { valued: ["-n", "--adjustment"] },
  ionice: { valued: ["-c", "--class", "-n", "--classdata", "-p", "--pid", "-P", "--pgid", "-u", "--uid"] },
  timeout: { valued: ["-s", "--signal", "-k", "--kill-after"], positional: 1 },
  nohup: { valued: [] },
  xargs: { valued: ["-a", "--arg-file", "-d", "--delimiter", "-E", "-e", "-I", "-i", "-L", "-l", "-n", "--max-args", "-P", "--max-procs", "-s", "--max-chars", "--process-slot-var"] },
  stdbuf: { valued: ["-i", "-o", "-e", "--input", "--output", "--error"] },
  time: { valued: ["-f", "--format", "-o", "--output"] },
  command: { valued: [] },
  exec: { valued: ["-a"] },
  chrt: { valued: ["-T", "-P", "-D"], positional: 1 },
  taskset: { valued: ["-c", "--cpu-list"], positional: 1 },
  setsid: { valued: [] },
  flock: { valued: ["-w", "--timeout", "-E", "--conflict-exit-code"], positional: 1 },
  nsenter: { valued: ["-t", "--target", "-S", "--setuid", "-G", "--setgid"] },
  unshare: { valued: [] },
  chroot: { valued: [], positional: 1 },
  strace: { valued: ["-e", "-o", "-p", "-s", "-u"] },
  ltrace: { valued: ["-e", "-o", "-p", "-s", "-u"] },
  fakeroot: { valued: ["-l", "--lib", "--faked", "-s", "-i"] },
  firejail: { valued: [] },
  "systemd-run": { valued: ["-u", "--unit", "-p", "--property", "-E", "--setenv"] },
  caffeinate: { valued: ["-t", "-w"] },
};
const INTERPRETERS = new Set(["python", "python2", "python3", "pypy", "pypy3", "node", "nodejs", "deno", "bun", "perl", "ruby", "php", "lua", "luajit", "rscript", "osascript", "pwsh", "powershell", "tclsh", "wish", "julia", "groovy", "jshell", "erl", "elixir", "iex", "racket", "guile", "sbcl", "ts-node", "tsx", "npx", "bunx"]);
const AWKS = new Set(["awk", "gawk", "mawk", "nawk", "busybox-awk"]);
const FINDERS = new Set(["find", "gfind", "fd", "fdfind"]);

/** Lower-case program basename, Windows extension and a python/lua version suffix stripped. */
export function programName(argv0: string): string {
  const base = path.basename(argv0.replace(/\\/g, "/")).toLowerCase().replace(/\.(exe|cmd|bat|ps1|com)$/, "");
  const m = /^(python|pypy|lua|perl|ruby|php|node)[0-9.]*$/.exec(base);
  if (m) return m[1] === "python" || m[1] === "pypy" ? (base.startsWith("pypy") ? "pypy" : "python3") : m[1]!;
  return base;
}

const isOpt = (a: string) => a.startsWith("-") && a !== "-";

/** For interpreters: inline-code flags (exact, `--flag=…`, or inside a short-flag cluster). */
const INLINE_FLAGS: Record<string, { short: string; long: readonly string[] }> = {
  python3: { short: "c", long: [] },
  pypy: { short: "c", long: [] },
  node: { short: "epr", long: ["--eval", "--print", "--require", "--import", "--input-type", "--loader", "--experimental-loader"] },
  nodejs: { short: "epr", long: ["--eval", "--print", "--require", "--import"] },
  bun: { short: "epr", long: ["--eval", "--print", "--preload"] },
  deno: { short: "", long: ["--eval"] },
  perl: { short: "eEMmx", long: [] },
  ruby: { short: "erI", long: [] },
  php: { short: "rBREFa", long: ["--run", "--process-begin", "--process-code", "--process-end", "--process-file", "--interactive"] },
  lua: { short: "eli", long: [] },
  luajit: { short: "eljb", long: [] },
  rscript: { short: "e", long: ["--expression"] },
  osascript: { short: "e", long: [] },
  tclsh: { short: "", long: [] },
  julia: { short: "eEL", long: ["--eval", "--print", "--load"] },
};

function interpreterProblem(prog: string, args: readonly string[]): string | null {
  if (prog === "pwsh" || prog === "powershell") {
    // A positional argument is a COMMAND for powershell (and anything after
    // -Command for both), so only an explicit -File script is allowed.
    if (args.some((a) => /^-(c|command|e|ec|encodedcommand|commandwithargs|cwa)$/i.test(a))) return `${prog} with an inline command`;
    if (!args.some((a) => /^-(f|file)$/i.test(a))) return `${prog} without -File (it would run its arguments as a command)`;
    return null;
  }
  if (prog === "deno" && args[0] === "eval") return "deno eval";
  if (["npx", "bunx", "ts-node", "tsx", "jshell", "erl", "elixir", "iex", "racket", "guile", "sbcl", "groovy", "wish"].includes(prog)) {
    if (args.some((a) => /^(-e|-p|--eval|--print|-c|--command|-x)$/.test(a) || /^--(eval|print)=/.test(a))) return `${prog} with inline code`;
    if (prog === "npx" || prog === "bunx") return `${prog} downloads and runs a package`;
  }
  const flags = INLINE_FLAGS[prog];
  for (const a of args) {
    if (a === "--") break;
    if (!isOpt(a)) break; // the script file: everything after is its own arguments
    if (flags) {
      if (flags.long.some((l) => a === l || a.startsWith(`${l}=`))) return `${prog} ${a.split("=")[0]} (inline code)`;
      if (!a.startsWith("--") && flags.short && [...a.slice(1)].some((ch) => flags.short.includes(ch))) return `${prog} ${a} (inline code)`;
    }
  }
  // python -m <module> runs a module FILE; that is a script, not inline code.
  const firstPos = args.findIndex((a) => !isOpt(a));
  const hasModule = (prog === "python3" || prog === "pypy") && args.some((a, i) => (a === "-m" || /^-[A-Za-z]*m$/.test(a)) && i < (firstPos === -1 ? args.length : firstPos + 1));
  if (!hasModule && (firstPos === -1 || args[firstPos] === "-")) return `${prog} with no script file (code would come from stdin)`;
  return null;
}

/**
 * Wave 6 review (MAJOR-1): where a command runs, so a script FILE it names
 * (`awk -f`, `sed -f`, `gawk -i`) can be judged. Without one, such a file
 * cannot be read and the argv is refused (it cannot be parsed safely).
 */
export interface ArgvContext {
  /** The (realpath) folder the argv runs in; relative script paths resolve against it. */
  cwd: string;
  /** The workspace roots a script file must resolve (realpath) inside. */
  roots: readonly string[];
}

/** Largest script file read for judging (256 KB). */
const MAX_SCRIPT_BYTES = 256 * 1024;

/**
 * Read a script file an awk / sed argv names, for judging: realpath inside a
 * workspace root, a regular file, at most 256 KB. Honest limit: the file is
 * judged when the run is checked; a change between the check and the run is
 * not seen (the same window as any file the user's own command reads).
 */
function readScript(file: string, ctx: ArgvContext | undefined): { text: string } | { error: string } {
  if (!ctx) return { error: `the script file ${file} cannot be judged here` };
  if (!file || file.includes("\0")) return { error: "an empty script file name" };
  let real: string;
  try {
    real = fs.realpathSync(path.resolve(ctx.cwd, file));
  } catch {
    return { error: `the script file ${file} does not exist` };
  }
  const inside = ctx.roots.some((r) => {
    try {
      return isWithin(real, fs.realpathSync(path.resolve(r)));
    } catch {
      return false;
    }
  });
  if (!inside) return { error: `the script file ${file} is outside the workspace roots` };
  try {
    const st = fs.statSync(real);
    if (!st.isFile()) return { error: `the script file ${file} is not a regular file` };
    if (st.size > MAX_SCRIPT_BYTES) return { error: `the script file ${file} is larger than 256 KB` };
    return { text: fs.readFileSync(real, "utf8") };
  } catch (err) {
    return { error: `the script file ${file} cannot be read (${(err as Error).message})` };
  }
}

/**
 * An awk program's text runs a command or touches a file other than its
 * input: system(), any `|` pipe (`print | "cmd"`, `"cmd" | getline`, `|&`),
 * any getline, a print/printf redirection (`> file`, `>> file`), or a gawk
 * `@load` / `@include` of an extension or another file. Strict on purpose:
 * `print ($1 > 5)` is refused too. `||` is allowed.
 */
export function awkSourceProblem(text: string): string | null {
  if (/\bsystem\s*\(/.test(text)) return "system()";
  if (/(^|[^|])\|(?!\|)/.test(text)) return "a | pipe to or from a command";
  if (/\bgetline\b/.test(text)) return "getline";
  if (/@\s*(load|include|namespace)\b/.test(text)) return "@load / @include";
  if (/\bprintf?\b[^;{}\n]*>/.test(text)) return "a print redirection to a file";
  return null;
}

/**
 * Review MAJOR-1: judge EVERY awk program source — the positional program,
 * each -e / --source (also beside -f), and each file given by -f / --file,
 * -E / --exec or -i / --include (read from inside the workspace roots only).
 * -l / --load (a shared-library extension) and -W (mawk/gawk compatibility
 * options, which include `-W exec` and `-W source=`) are refused outright.
 */
function awkProblem(args: readonly string[], ctx: ArgvContext | undefined): string | null {
  const sources: { label: string; text: string }[] = [];
  let explicit = false;
  let program: string | undefined;
  const fromFile = (opt: string, file: string): string | null => {
    const r = readScript(file, ctx);
    if ("error" in r) return `awk ${opt}: ${r.error}`;
    sources.push({ label: `${opt} ${file}`, text: r.text });
    return null;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") {
      if (!explicit) program = args[i + 1];
      break;
    }
    if (!isOpt(a)) {
      if (!explicit) program = a;
      break;
    }
    const long = /^--([a-z-]+)(?:=(.*))?$/s.exec(a);
    if (long) {
      const name = long[1]!;
      const value = long[2] ?? (["file", "exec", "include", "source", "load", "field-separator", "assign"].includes(name) ? args[++i] ?? "" : undefined);
      if (name === "file" || name === "exec" || name === "include") {
        const p = fromFile(`--${name}`, value ?? "");
        if (p) return p;
        if (name !== "include") explicit = true;
        if (name === "exec") break;
      } else if (name === "source") {
        sources.push({ label: "--source", text: value ?? "" });
        explicit = true;
      } else if (name === "load") {
        return "awk --load (loads a shared-library extension)";
      }
      continue;
    }
    // A short option: the first letter decides; a valued one takes the rest of the word or the next argument.
    const ch = a[1]!;
    if ("fEieFvlW".includes(ch)) {
      const value = a.length > 2 ? a.slice(2) : args[++i] ?? "";
      if (ch === "W") return "awk -W (compatibility options such as -W exec cannot be judged here)";
      if (ch === "l") return "awk -l (loads a shared-library extension)";
      if (ch === "f" || ch === "E" || ch === "i") {
        const p = fromFile(`-${ch}`, value);
        if (p) return p;
        if (ch !== "i") explicit = true;
        if (ch === "E") break;
      } else if (ch === "e") {
        sources.push({ label: "-e", text: value });
        explicit = true;
      }
      continue;
    }
  }
  if (program !== undefined) sources.push({ label: "the program", text: program });
  if (sources.length === 0) return "awk with no program";
  for (const s of sources) {
    const p = awkSourceProblem(s.text);
    if (p) return `awk running a command or writing a file (${p} in ${s.label})`;
  }
  return null;
}

const SEDS = new Set(["sed", "gsed"]);

/**
 * A sed script runs a command or touches another file: the `e` command (at
 * any command position, after any address) or an `s` command whose flags
 * include `e`. With --sandbox (required, below) GNU sed itself also rejects
 * e, w and r; this is the second layer. Strict: an `e` after a `;` inside an
 * `s` replacement or an `a`/`i`/`c` text is refused too.
 */
export function sedScriptProblem(text: string): string | null {
  // s<d>regex<d>replacement<d>flags, any delimiter, escapes honoured.
  const sCmd = /s([^\\\n])((?:\\.|(?!\1)[^\\\n])*)\1((?:\\.|(?!\1)[^\\\n])*)\1([A-Za-z0-9]*)/g;
  for (const m of text.matchAll(sCmd)) if (m[4]!.includes("e")) return "an s///e command (it runs the pattern space as a shell command)";
  // Every command position: the start, and after ; newline { or }.
  const address = /^(?:\s|[0-9$~,+!IM]|\/(?:\\.|[^/\\\n])*\/|\\([^\n])(?:\\.|(?!\1)[^\n])*\1)*/;
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (";\n{}".includes(text[i]!)) starts.push(i + 1);
  for (const at of starts) {
    const rest = text.slice(at);
    const skip = address.exec(rest)?.[0].length ?? 0;
    // No other sed command starts with `e`, and `ecmd` is the e command too.
    if (rest[skip] === "e") return "the e command (it runs a shell command)";
  }
  return null;
}

/**
 * Review MAJOR-1: sed must run with --sandbox (GNU: no e, w or r), and every
 * script — the positional one, each -e / --expression, each -f / --file
 * (read from inside the workspace roots only) — must pass sedScriptProblem.
 * A sed without --sandbox (BSD sed has none) is refused.
 */
function sedProblem(args: readonly string[], ctx: ArgvContext | undefined): string | null {
  if (!args.includes("--sandbox")) return "sed without --sandbox (its e, w and r commands reach the shell and the disk; add --sandbox)";
  const scripts: { label: string; text: string }[] = [];
  let explicit = false;
  let positional: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") {
      if (!explicit) positional = args[i + 1];
      break;
    }
    if (!isOpt(a)) {
      if (!explicit && positional === undefined) positional = a;
      continue;
    }
    const long = /^--([a-z-]+)(?:=(.*))?$/s.exec(a);
    if (long) {
      const name = long[1]!;
      if (name === "expression" || name === "file") {
        const value = long[2] ?? args[++i] ?? "";
        explicit = true;
        if (name === "file") {
          const r = readScript(value, ctx);
          if ("error" in r) return `sed --file: ${r.error}`;
          scripts.push({ label: `--file ${value}`, text: r.text });
        } else scripts.push({ label: "--expression", text: value });
      } else if (name === "line-length") {
        if (long[2] === undefined) i++;
      }
      continue;
    }
    // Short cluster: e / f take the rest of the word or the next argument; l takes a number; i an attached suffix.
    for (let j = 1; j < a.length; j++) {
      const ch = a[j]!;
      if (ch === "e" || ch === "f") {
        const value = j + 1 < a.length ? a.slice(j + 1) : args[++i] ?? "";
        explicit = true;
        if (ch === "f") {
          const r = readScript(value, ctx);
          if ("error" in r) return `sed -f: ${r.error}`;
          scripts.push({ label: `-f ${value}`, text: r.text });
        } else scripts.push({ label: "-e", text: value });
        break;
      }
      if (ch === "l") {
        if (j + 1 === a.length) i++;
        break;
      }
      if (ch === "i") break;
    }
  }
  if (!explicit) {
    if (positional === undefined) return "sed with no script";
    scripts.push({ label: "the script", text: positional });
  }
  for (const s of scripts) {
    const p = sedScriptProblem(s.text);
    if (p) return `sed ${p} in ${s.label}`;
  }
  return null;
}

/**
 * Review MAJOR-1: other INTERPRETER-CAPABLE tools, each with the options (or
 * subcommands, or arguments) that make it run a command. `whole` refuses the
 * program outright: it runs commands from its own arguments or a terminal
 * this server does not give it, so no argv of it can be judged safely.
 */
interface ExecSpec {
  long?: readonly string[];
  short?: string;
  whole?: string;
  argMatch?: RegExp;
  subcommands?: readonly string[];
}
const EDITOR = "an editor that runs : commands (-c, +cmd, :!)";
const PAGER = "a pager (it can run a shell with !)";
const TAR: ExecSpec = { long: ["--to-command", "--use-compress-program", "--checkpoint-action", "--info-script", "--new-volume-script", "--rsh-command"], short: "IF" };
export const EXEC_TOOLS: Readonly<Record<string, ExecSpec>> = {
  vi: { whole: EDITOR },
  vim: { whole: EDITOR },
  nvim: { whole: EDITOR },
  gvim: { whole: EDITOR },
  view: { whole: EDITOR },
  vimdiff: { whole: EDITOR },
  rvim: { whole: EDITOR },
  ex: { whole: EDITOR },
  ed: { whole: "an editor that runs !commands" },
  emacs: { whole: "an editor that evaluates code" },
  less: { whole: PAGER },
  more: { whole: PAGER },
  most: { whole: PAGER },
  pg: { whole: PAGER },
  man: { whole: PAGER },
  gdb: { whole: "a debugger (it runs commands)" },
  lldb: { whole: "a debugger (it runs commands)" },
  expect: { whole: "a Tcl interpreter" },
  tar: TAR,
  gtar: TAR,
  bsdtar: TAR,
  rsync: { long: ["--rsh", "--rsync-path"], short: "e" },
  // -o (ProxyCommand, LocalCommand, …), -S (a program) and -F (a config with those) run commands.
  scp: { short: "oSF" },
  sftp: { short: "oSF" },
  make: { long: ["--eval"], short: "E", argMatch: /\$[({]|^(SHELL|MAKESHELL|\.SHELLFLAGS|MAKEFLAGS|MFLAGS|GNUMAKEFLAGS)=/ },
  gmake: { long: ["--eval"], short: "E", argMatch: /\$[({]|^(SHELL|MAKESHELL|\.SHELLFLAGS|MAKEFLAGS|MFLAGS|GNUMAKEFLAGS)=/ },
  npm: { long: ["--call", "--script-shell"], short: "c", subcommands: ["exec", "x"] },
  pnpm: { subcommands: ["dlx", "exec"] },
  yarn: { subcommands: ["dlx", "exec"] },
  bun: { subcommands: ["x"] },
  // A dot-command at the start of any line (`.shell`, `.system`); `./db.sqlite` and `.data.db` are paths.
  sqlite3: { long: ["-cmd", "-init"], argMatch: /(^|\n)\s*\.[A-Za-z]+(\s|$)/ },
  zip: { long: ["--unzip-command", "-TT"] },
  tcpdump: { short: "z" },
};

/** The option in `args` (before `--`) from `long` (exact or `--opt=`), or a short flag from `short` (alone or in a cluster). */
export function hasOption(args: readonly string[], long: readonly string[], short: string): string | undefined {
  for (const a of args) {
    if (a === "--") return undefined;
    if (long.some((l) => a === l || a.startsWith(`${l}=`))) return a.split("=")[0];
    if (short && /^-[A-Za-z]+/.test(a) && !a.startsWith("--") && [...a.slice(1).replace(/[=].*$/, "")].some((ch) => short.includes(ch))) return a;
  }
  return undefined;
}

/** EXEC_TOOLS for one command, or null. */
function execToolProblem(prog: string, args: readonly string[]): string | null {
  const spec = EXEC_TOOLS[prog];
  if (!spec) return null;
  if (spec.whole) return `${prog} is ${spec.whole}`;
  const bad = hasOption(args, spec.long ?? [], spec.short ?? "");
  if (bad) return `${prog} ${bad} runs a command`;
  if (spec.subcommands) {
    const sub = args.find((a) => !a.startsWith("-"));
    if (sub && spec.subcommands.includes(sub)) return `${prog} ${sub} downloads or runs a command`;
  }
  if (spec.argMatch && args.some((a) => spec.argMatch!.test(a))) return `${prog} with an argument that runs a command`;
  return null;
}

/** The index where a launcher's wrapped command starts, or -1 (none / a pid mode). */
function wrappedIndex(prog: string, args: readonly string[]): number {
  const spec = LAUNCHERS[prog];
  if (!spec) return -1;
  let i = 0;
  let positional = spec.positional ?? 0;
  while (i < args.length) {
    const a = args[i]!;
    if (a === "--") {
      i++;
      break;
    }
    if (prog === "env" && /^[A-Za-z_][A-Za-z0-9_]*=/.test(a)) {
      i++;
      continue;
    }
    if (isOpt(a)) {
      // `-n5` / `--signal=KILL` carry their value; `-n 5` takes the next arg.
      const takesNext = spec.valued.includes(a) && !a.includes("=");
      i += takesNext ? 2 : 1;
      continue;
    }
    if (positional > 0) {
      positional--;
      i++;
      continue;
    }
    break;
  }
  return i < args.length ? i : -1;
}

function check(argv: readonly string[], depth: number, ctx: ArgvContext | undefined): string | null {
  if (depth > 12) return "too many nested launchers";
  if (argv.length === 0 || !argv[0]) return null;
  const prog = programName(argv[0]);
  const args = argv.slice(1);

  if (ESCALATE.has(prog)) return `privilege escalation (${prog})`;
  if (STRING_LAUNCHERS.has(prog)) return `${prog} runs its argument through a shell`;
  // Review MAJOR-1: the interpreter-capable tools table.
  const exec = execToolProblem(prog, args);
  if (exec) return exec;
  if (SEDS.has(prog)) return sedProblem(args, ctx);
  if (SHELLS.has(prog)) {
    if (prog === "busybox") return args.length > 0 ? check(args, depth + 1, ctx) : "busybox with no applet";
    // Review MAJOR-1: -c in any cluster (-c, -fc, -ic; -C is fish's init
    // command), --command in any form, and fish's --init-command.
    if (args.some((a) => /^-[a-z]*c[a-z]*$/i.test(a) || /^--(command|init-command)(=|$)/.test(a))) return `${prog} -c / --command / --init-command inline command`;
    if (!args.some((a) => !isOpt(a))) return `${prog} with no script file (commands would come from stdin)`;
    if (args.some((a) => a === "-s" || a === "-")) return `${prog} reading commands from stdin`;
    return null;
  }
  if (prog === "cmd" && args.some((a) => /^\/[ck]$/i.test(a))) return "cmd /c inline command";
  if (prog === "env" && args.some((a) => a === "-S" || a.startsWith("--split-string") || /^-[a-zA-Z]*S/.test(a))) return "env -S (splits a command string)";
  if (prog === "flock" && args.some((a) => a === "-c" || a.startsWith("--command"))) return "flock -c (runs a command string)";
  if (FINDERS.has(prog)) {
    const bad = prog === "find" || prog === "gfind" ? args.find((a) => /^-(exec|execdir|ok|okdir)$/.test(a)) : args.find((a) => /^(-x|-X|--exec|--exec-batch)(=|$)/.test(a));
    if (bad) return `${prog} ${bad} runs a program`;
    return null;
  }
  if (AWKS.has(prog)) return awkProblem(args, ctx);
  if (INTERPRETERS.has(prog)) return interpreterProblem(prog, args);
  if (prog === "git") {
    if (args.some((a) => a === "-c" || a.startsWith("--config-env") || /^-c./.test(a))) return "git -c / --config-env (a config override can run a shell)";
    if (args.some((a) => /^--(upload-pack|receive-pack|exec)(=|$)/.test(a) || a === "-u")) return "git with a remote helper program";
    // Review MAJOR-1: --exec-path names the folder git runs its own helpers from.
    if (args.some((a) => /^--exec-path(=|$)/.test(a))) return "git --exec-path (a folder of programs git would run)";
    return null;
  }
  if (prog in LAUNCHERS) {
    // Precise unwrap ...
    const at = wrappedIndex(prog, args);
    if (at !== -1) {
      const inner = check(args.slice(at), depth + 1, ctx);
      if (inner) return `${prog} → ${inner}`;
    }
    // ... and the strict fallback: any later argument naming a runner.
    for (let i = 0; i < args.length; i++) {
      const p = programName(args[i]!);
      if (SHELLS.has(p) || INTERPRETERS.has(p) || AWKS.has(p) || SEDS.has(p) || p in EXEC_TOOLS || FINDERS.has(p) || ESCALATE.has(p) || STRING_LAUNCHERS.has(p) || p in LAUNCHERS || p === "cmd" || p === "git") {
        if (i === at) continue;
        const inner = check(args.slice(i), depth + 1, ctx);
        if (inner) return `${prog} → ${inner}`;
      }
    }
  }
  return null;
}

/**
 * Why a saved command's argv is refused (it could reach a shell or inline
 * code), or null. `ctx` (where it runs, and the workspace roots) lets a
 * script file an awk / sed argv names be read and judged; without it such
 * an argv is refused.
 */
export function savedCommandArgvProblem(argv: readonly string[], ctx?: ArgvContext): string | null {
  return check(argv, 0, ctx);
}

/**
 * Wave 6: the chain of commands an argv runs, outermost first, by the precise
 * launcher unwrap above: `["timeout","5","env","A=1","git","status"]` gives
 * the full argv, then `["env","A=1","git","status"]`, then `["git","status"]`.
 * busybox applets are unwrapped too. Callers judge EVERY program in the chain
 * (a program allowlist, the git repo check), so a launcher cannot carry an
 * unlisted program past them. `assignments` are the `VAR=value` arguments
 * every `env` in the chain sets.
 */
export function launcherChain(argv: readonly string[]): { chain: string[][]; assignments: string[] } {
  const chain: string[][] = [];
  const assignments: string[] = [];
  let cur: readonly string[] = argv;
  for (let depth = 0; depth <= 12 && cur.length > 0 && cur[0]; depth++) {
    chain.push([...cur]);
    const prog = programName(cur[0]);
    const args = cur.slice(1);
    if (prog === "busybox") {
      cur = args;
      continue;
    }
    if (!(prog in LAUNCHERS)) break;
    const at = wrappedIndex(prog, args);
    if (prog === "env") for (const a of args.slice(0, at === -1 ? args.length : at)) if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(a)) assignments.push(a);
    if (at === -1) break;
    cur = args.slice(at);
  }
  return { chain, assignments };
}
