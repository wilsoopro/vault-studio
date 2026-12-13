#!/usr/bin/env node
/**
 * scripts/doctor.mjs — `npm run doctor`: is this install ready to run?
 *
 * Prints one PASS / WARN / FAIL line per check and exits 1 when any check
 * FAILs (0 otherwise). Plain Node, no dependencies. It reuses the server's
 * own TypeScript (the zod ConfigSchema through loadConfig, the agent-CLI
 * probes in detect.ts) through tsx's import API, which `npm ci` installs;
 * without tsx it falls back to a JSON-only config check and says so.
 *
 * Checks: Node version; config.json parses against ConfigSchema; the data
 * home is writable; the token exists (the login URL is printed with the
 * token MASKED, last 4 characters only); dist/ is built; each provider
 * (Bedrock: an AWS identity via the aws CLI when it is installed — this
 * script never opens AWS config or credential files itself; Anthropic /
 * OpenAI-compatible: a key is PRESENT, never printed); each agent CLI
 * (installed, version, signed in); the budget; whether the setup wizard was
 * finished (S7, <home>/setup.json); the port.
 *
 * Read-only apart from one temp file it writes and removes to prove the data
 * home is writable. Prints no secret, account number or user name.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const MIN_NODE_MAJOR = 22;
/** Long-term memory (node:sqlite) needs this minor of Node 22. */
export const SQLITE_NODE = [22, 5];

/** One result line. `level` is PASS, WARN or FAIL. */
export function formatLine(r) {
  return `${r.level.padEnd(4)}  ${r.label.padEnd(16)} ${r.detail}`;
}

/** The closing line and the exit code (1 when anything FAILed). */
export function summarize(results) {
  const n = { PASS: 0, WARN: 0, FAIL: 0 };
  for (const r of results) n[r.level] = (n[r.level] ?? 0) + 1;
  return { line: `doctor: ${n.PASS} pass, ${n.WARN} warn, ${n.FAIL} fail`, exitCode: n.FAIL > 0 ? 1 : 0 };
}

/** Node >= 22 (package.json engines); 22.0-22.4 runs but has no node:sqlite for Memory. */
export function checkNode(versions = process.versions) {
  const raw = String(versions?.node ?? "");
  const m = /^(\d+)\.(\d+)/.exec(raw);
  if (!m) return { level: "FAIL", label: "node", detail: `cannot read the Node version ("${raw}")` };
  const [major, minor] = [Number(m[1]), Number(m[2])];
  if (major < MIN_NODE_MAJOR) return { level: "FAIL", label: "node", detail: `v${raw} is too old: Vault Studio needs Node ${MIN_NODE_MAJOR} or newer` };
  if (major === SQLITE_NODE[0] && minor < SQLITE_NODE[1]) {
    return { level: "WARN", label: "node", detail: `v${raw}: runs, but Memory needs ${SQLITE_NODE.join(".")}+ (node:sqlite)` };
  }
  return { level: "PASS", label: "node", detail: `v${raw} (>= ${MIN_NODE_MAJOR})` };
}

/** `abcdef…wxyz` -> `****wxyz`. Never returns more than the last 4 characters. */
export function maskToken(token) {
  const t = String(token ?? "").trim();
  return t.length <= 4 ? "****" : `****${t.slice(-4)}`;
}

/** The sign-in URL with the token masked; a wildcard bind is reached on loopback. */
export function loginUrl(host, port, token) {
  const h = !host || host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host.includes(":") ? `[${host}]` : host;
  return `http://${h}:${port}/login?token=${maskToken(token)}`;
}

/** Drop anything that could be an account number or key from probe output. */
export function scrub(text) {
  return String(text ?? "")
    .replace(/\b\d{12}\b/g, "<account>")
    .replace(/\b(AKIA|ASIA)[A-Z0-9]{12,}\b/g, "<key>")
    .replace(/arn:aws[a-z-]*:[^\s"']+/g, "<arn>")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean)
    ?.slice(0, 160) ?? "";
}

/** The first executable called `name` on PATH (plus Windows extensions), else null. */
export function which(name, env = process.env) {
  const exts = process.platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, name + ext);
      try {
        fs.accessSync(p, fs.constants.X_OK);
        if (fs.statSync(p).isFile()) return p;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

/** Import one of the server's .ts modules through tsx; null when tsx is missing. */
async function importTs(rel) {
  let api;
  try {
    api = await import("tsx/esm/api");
  } catch {
    return null;
  }
  return api.tsImport(pathToFileURL(path.join(REPO, rel)).href, import.meta.url);
}

function run(file, args, opts) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 20_000, ...opts }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err?.code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

function resolveHome(env) {
  const v = env.VAULT_STUDIO_HOME;
  return v && v.trim() !== "" ? path.resolve(v) : path.join(os.homedir(), ".vault-studio");
}

/** config.json against the server's ConfigSchema (merged over config.example.json, as at start). */
async function checkConfig(home, env) {
  const file = path.join(home, "config.json");
  if (!fs.existsSync(file)) {
    return { result: { level: "FAIL", label: "config", detail: "no config.json in the data home: cp config.example.json <data home>/config.json" } };
  }
  let mod = null;
  try {
    mod = await importTs("server/config.ts");
  } catch (e) {
    return { result: { level: "FAIL", label: "config", detail: `could not load the server's config module: ${scrub(e?.message)}` } };
  }
  if (!mod) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      const obj = typeof raw === "object" && raw !== null && !Array.isArray(raw);
      return {
        result: obj
          ? { level: "WARN", label: "config", detail: "config.json is valid JSON; the full schema check needs tsx (run npm ci)" }
          : { level: "FAIL", label: "config", detail: "config.json is not a JSON object" },
        config: obj ? raw : undefined,
      };
    } catch (e) {
      return { result: { level: "FAIL", label: "config", detail: `config.json is not valid JSON: ${scrub(e?.message)}` } };
    }
  }
  try {
    const config = mod.loadConfig({ env, home });
    let port = config.port;
    try {
      port = mod.resolvePort(config, env);
    } catch (e) {
      return { result: { level: "FAIL", label: "config", detail: scrub(e?.message) }, config };
    }
    const n = Object.keys(config.providers ?? {}).length;
    return { result: { level: "PASS", label: "config", detail: `config.json is valid (${n} provider(s), default "${config.defaultProvider}")` }, config, port };
  } catch (e) {
    // A zod error lists each failing path; keep the first line.
    return { result: { level: "FAIL", label: "config", detail: `config.json does not match the schema: ${scrub(e?.message)}` } };
  }
}

function checkHome(home) {
  if (!fs.existsSync(home)) return { level: "FAIL", label: "data home", detail: "the data home does not exist; create it (mkdir -p) and copy config.example.json in" };
  const probe = path.join(home, `.doctor-${process.pid}.tmp`);
  try {
    fs.writeFileSync(probe, "ok", { mode: 0o600 });
    fs.rmSync(probe, { force: true });
    return { level: "PASS", label: "data home", detail: "writable" };
  } catch (e) {
    return { level: "FAIL", label: "data home", detail: `not writable (${e?.code ?? "error"})` };
  }
}

function checkToken(home, host, port) {
  let token = "";
  try {
    token = fs.readFileSync(path.join(home, "token"), "utf8").trim();
  } catch {
    /* missing */
  }
  if (!token) return { level: "WARN", label: "token", detail: "no token yet: the first npm start creates it and prints the login URL" };
  return { level: "PASS", label: "token", detail: `login URL ${loginUrl(host, port, token)} (full URL: node scripts/gen-token.mjs)` };
}

function checkDist() {
  return fs.existsSync(path.join(REPO, "dist", "index.html"))
    ? { level: "PASS", label: "web build", detail: "dist/ is built" }
    : { level: "FAIL", label: "web build", detail: "dist/ is missing: run npm run build" };
}

export function checkBudget(budget) {
  const b = budget ?? { mode: "off" };
  if (b.mode === "off") return { level: "WARN", label: "budget", detail: "off: no monthly spending cap (Usage > Monthly budget)" };
  return { level: "PASS", label: "budget", detail: `${b.mode} at $${b.monthlyUsd} a month, warn at ${b.warnAtPct ?? 80}%${b.allowUnpriced ? ", unpriced models allowed" : ""}` };
}

/**
 * S7: the setup wizard was finished when <home>/setup.json carries a
 * `completedAt` (server/setup.ts). Otherwise WARN with the URL that opens it
 * (no token in it: the token line above has the sign-in link).
 */
export function checkSetup(home, host, port) {
  let done = null;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(home, "setup.json"), "utf8"));
    if (typeof raw?.completedAt === "string") done = raw.completedAt;
  } catch {
    /* missing or unreadable: not finished */
  }
  if (done) return { level: "PASS", label: "setup", detail: `wizard finished ${done.slice(0, 10)}` };
  const h = !host || host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host.includes(":") ? `[${host}]` : host;
  return { level: "WARN", label: "setup", detail: `Setup: incomplete (run the wizard at http://${h}:${port}/?setup=1)` };
}

/**
 * Free = we can bind it. In use = WARN when the holder looks like a Vault
 * Studio (its /api/health answers 200 {ok:true} or 401 {error:"unauthorized"}),
 * else FAIL. The token is NOT sent: whatever holds the port may not be ours.
 */
async function checkPort(host, port) {
  const bindHost = host || "127.0.0.1";
  const free = await new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", (e) => resolve(e?.code === "EADDRINUSE" ? false : e?.code ?? "error"));
    srv.listen(port, bindHost, () => srv.close(() => resolve(true)));
  });
  if (free === true) return { level: "PASS", label: "port", detail: `${bindHost}:${port} is free` };
  if (free !== false) return { level: "FAIL", label: "port", detail: `cannot bind ${bindHost}:${port} (${free})` };
  const probeHost = bindHost === "0.0.0.0" || bindHost === "::" ? "127.0.0.1" : bindHost;
  try {
    const res = await fetch(`http://${probeHost.includes(":") ? `[${probeHost}]` : probeHost}:${port}/api/health`, { signal: AbortSignal.timeout(3000) });
    const body = await res.json().catch(() => ({}));
    if ((res.ok && body?.ok === true) || (res.status === 401 && body?.error === "unauthorized")) {
      return { level: "WARN", label: "port", detail: `${bindHost}:${port} is in use by a running Vault Studio (stop it before npm start, or set VAULT_STUDIO_PORT)` };
    }
  } catch {
    /* not ours */
  }
  return { level: "FAIL", label: "port", detail: `${bindHost}:${port} is in use by another program (set VAULT_STUDIO_PORT or "port" in config.json)` };
}

/**
 * Edition 3 (package A): the optional Slacker tab (config.slacker). PASS
 * when it is unset (optional), else installed / configured / recipe count.
 * Reads only the command's file mode and the recipes folder listing; nothing
 * is run.
 */
export function checkSlacker(slacker, env = process.env, userHome = os.homedir()) {
  const s = slacker ?? {};
  // The name people see for this tool; the config key stays `slacker`.
  const label = "site-decoder";
  if (!s.command && !s.enabled) return { level: "PASS", label, detail: "Site Decoder: not set up (optional; Settings > Site Decoder)" };
  const expand = (p) => (p === "~" ? userHome : p.startsWith("~/") ? path.join(userHome, p.slice(2)) : p);
  const isExe = (f) => {
    try {
      if (!fs.statSync(f).isFile()) return false;
      fs.accessSync(f, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  const cmd = s.command ? expand(s.command) : "";
  const installed = cmd ? (/[\\/]/.test(cmd) ? isExe(cmd) : which(cmd, env) !== null) : false;
  // A model is optional: with none saved the program uses its own.
  const configured = Boolean(s.command);
  let recipes = 0;
  try {
    recipes = fs.readdirSync(path.join(expand(s.home || "~/.slacker"), "recipes")).filter((f) => f.toLowerCase().endsWith(".json")).length;
  } catch {
    /* no recipes folder yet */
  }
  const detail = `Site Decoder: ${installed ? "installed" : "not installed"}, ${configured ? "configured" : "not configured (no program chosen)"}, ${s.enabled ? "on" : "off"}, ${recipes} recipe(s)`;
  return { level: installed && configured ? "PASS" : "WARN", label, detail };
}

/** Run every check in order and return the results (the CLI prints them). */
export async function runDoctor(env = process.env) {
  const results = [checkNode()];
  const home = resolveHome(env);
  const { result, config, port: resolved } = await checkConfig(home, env);
  results.push(result);
  results.push(checkHome(home));
  const host = config?.bindHost ?? "127.0.0.1";
  const port = resolved ?? (Number(env.VAULT_STUDIO_PORT) || config?.port || 5480);
  results.push(checkToken(home, host, port));
  results.push(checkDist());
  if (config) {
    results.push(...(await checkProviders(config, home, env)));
    results.push(...(await checkClis(config, env)));
    results.push(checkBudget(config.budget));
    results.push(checkSlacker(config.slacker, env));
  }
  results.push(checkSetup(home, host, port));
  results.push(await checkPort(host, port));
  return results;
}

function isMain() {
  try {
    return fs.realpathSync(process.argv[1] ?? "") === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const results = await runDoctor();
  for (const r of results) console.log(formatLine(r));
  const { line, exitCode } = summarize(results);
  console.log(line);
  process.exitCode = exitCode;
}

/** Provider names that have a non-empty apiKey in secrets.json (names only; values are never kept). */
function keyedProviders(home) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(home, "secrets.json"), "utf8"));
    return new Set(Object.entries(raw ?? {}).filter(([, v]) => typeof v?.apiKey === "string" && v.apiKey.trim() !== "").map(([k]) => k));
  } catch {
    return new Set();
  }
}

async function checkProviders(config, home, env) {
  const out = [];
  const keyed = keyedProviders(home);
  const aws = which("aws", env);
  for (const [name, p] of Object.entries(config.providers ?? {})) {
    const label = `provider ${name}`;
    // A provider that cannot work is a FAIL only when it is the default; any other is a WARN.
    const bad = name === config.defaultProvider ? "FAIL" : "WARN";
    const hasKey = keyed.has(name) || (typeof p.apiKey === "string" && p.apiKey.trim() !== "");
    if (p.type === "bedrock") {
      if (!aws) {
        out.push({ level: "WARN", label, detail: "aws CLI not found, so the AWS identity was not checked (use Test connection in Settings)" });
        continue;
      }
      const args = ["sts", "get-caller-identity", "--output", "json"];
      if (p.profile) args.push("--profile", p.profile);
      if (p.region) args.push("--region", p.region);
      const r = await run(aws, args, { env });
      const via = p.profile ? `profile ${p.profile}` : "default credential chain";
      out.push(r.ok
        ? { level: "PASS", label, detail: `bedrock: an AWS identity resolves (${via})` }
        : { level: bad, label, detail: `bedrock: no AWS identity (${via}): ${scrub(r.stderr) || "aws sts failed"}` });
    } else if (p.type === "anthropic") {
      const viaEnv = typeof env.ANTHROPIC_API_KEY === "string" && env.ANTHROPIC_API_KEY !== "";
      out.push(hasKey || viaEnv
        ? { level: "PASS", label, detail: `anthropic: API key present (${hasKey ? "secrets.json" : "ANTHROPIC_API_KEY"})` }
        : { level: bad, label, detail: "anthropic: no API key (Settings > Providers, or ANTHROPIC_API_KEY)" });
    } else if (p.type === "openai-compatible") {
      out.push(hasKey
        ? { level: "PASS", label, detail: `openai-compatible: key present (${p.baseURL ?? "no baseURL"})` }
        : { level: "WARN", label, detail: "openai-compatible: no key stored (fine for a keyless local server)" });
    } else if (p.type === "cli") {
      out.push({ level: "PASS", label, detail: `agent CLI "${p.cli ?? "?"}" (checked below)` });
    } else {
      out.push({ level: "PASS", label, detail: `${p.type}: nothing to check` });
    }
  }
  if (out.length === 0) out.push({ level: "WARN", label: "providers", detail: "no provider configured: add one in Settings > Providers" });
  return out;
}

/** Each CLI named in cliTools or by a cli provider: installed, version, signed in (the server's own probes). */
async function checkClis(config, env) {
  const ids = new Set(Object.keys(config.cliTools ?? {}));
  for (const p of Object.values(config.providers ?? {})) if (p.type === "cli" && p.cli) ids.add(p.cli);
  if (ids.size === 0) return [];
  let adapters;
  let detect;
  try {
    adapters = (await importTs("server/providers/cli/adapters.ts"))?.CLI_ADAPTERS;
    detect = (await importTs("server/providers/cli/detect.ts"))?.detectCli;
  } catch {
    /* fall through */
  }
  if (!adapters || !detect) return [{ level: "WARN", label: "agent CLIs", detail: "CLI probes need tsx (run npm ci)" }];
  const out = [];
  for (const id of [...ids].sort()) {
    const a = adapters[id];
    const label = `cli ${id}`;
    if (!a) { out.push({ level: "WARN", label, detail: "not a known agent CLI" }); continue; }
    const t = config.cliTools?.[id] ?? {};
    const used = Boolean(t.chatEnabled || t.engineEnabled) || Object.values(config.providers ?? {}).some((p) => p.type === "cli" && p.cli === id);
    const bad = used ? "FAIL" : "WARN";
    const s = await detect(a, { ...(t.binaryPath ? { binaryPath: t.binaryPath } : {}), baseEnv: env, timeoutMs: 10_000 });
    if (!s.installed) { out.push({ level: bad, label, detail: `${a.label} not found (${s.installHint})` }); continue; }
    const v = s.version ? ` ${s.version}` : "";
    if (s.auth === "ok") out.push({ level: "PASS", label, detail: `${a.label}${v}, signed in` });
    else if (s.auth === "login-needed") out.push({ level: bad, label, detail: `${a.label}${v}, not signed in. ${s.loginHint}` });
    else out.push({ level: "PASS", label, detail: `${a.label}${v}, installed (it has no sign-in status command)` });
  }
  return out;
}
