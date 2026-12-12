/**
 * server/tools-status.ts — read-only facts for Settings > Tools & connections.
 *
 *  - awsStatus(): is the AWS CLI on PATH (and its version), and which profile
 *    NAMES the shared AWS config file declares. Only the config file is read
 *    (AWS_CONFIG_FILE, else ~/.aws/config); the credentials file is NEVER
 *    opened, and no value other than a section name leaves this module. The
 *    file path itself is not returned (it would put the home folder on screen).
 *  - chatProbe(): ONE short real prompt through a provider, so "Test with one
 *    prompt" proves inference works, not only the model list. The caller (the
 *    UI) shows a cost warning before it calls; nothing here runs on its own.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { redactString } from "./redact.js";
import { resolveBinary, runProbe } from "./providers/cli/spawn.js";
import type { Provider } from "./providers/base.js";

/** Same rule the Connections AWS guide uses for a profile name. */
export const AWS_PROFILE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
const MAX_PROFILES = 200;
const MAX_CONFIG_BYTES = 1_000_000;

export interface AwsStatus {
  cli: { installed: boolean; version?: string; error?: string };
  configFile: "found" | "missing" | "unreadable";
  /** Profile names only, sorted, "default" first when present. */
  profiles: string[];
  /** Each profile's `region` setting (a region name only), to pre-fill the Bedrock form. */
  regions?: Record<string, string>;
}

const AWS_REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/;

/** Profiles whose section signs in through AWS IAM Identity Center (sso_session or sso_start_url). */
export function parseAwsSsoProfiles(text: string): Set<string> {
  const out = new Set<string>();
  let current: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const sec = /^\s*\[\s*([^\]]+?)\s*\]\s*$/.exec(line);
    if (sec) {
      const s = sec[1]!;
      const p = /^profile\s+(\S+|"[^"]+")$/.exec(s);
      current = s === "default" ? "default" : p ? p[1]!.replace(/^"(.*)"$/, "$1") : undefined;
      continue;
    }
    if (current && /^\s*(sso_session|sso_start_url)\s*=/.test(line)) out.add(current);
  }
  return out;
}

export interface AwsSignInCommand {
  binary: string;
  args: string[];
}

/**
 * The sign-in command for an AWS profile on this computer: aws sso login (an
 * SSO profile) or aws configure. With `browserLogin`, a profile that is not
 * SSO gets `aws login` instead: the browser sign-in, which asks for no keys
 * (the caller checks the AWS CLI is new enough for it).
 */
export function awsSignInCommand(
  env: NodeJS.ProcessEnv,
  profile: string | undefined,
  opts: { browserLogin?: boolean } = {},
): AwsSignInCommand | undefined {
  const aws = resolveBinary("aws", env);
  if (!aws) return undefined;
  const name = profile && AWS_PROFILE_NAME_RE.test(profile) ? profile : undefined;
  let sso = false;
  try {
    const text = fs.readFileSync(awsConfigPath(env), "utf8");
    sso = parseAwsSsoProfiles(text).has(name ?? "default");
  } catch {
    /* no config file: aws configure creates one */
  }
  const withProfile = name ? ["--profile", name] : [];
  if (sso) return { binary: aws, args: ["sso", "login", ...withProfile] };
  return { binary: aws, args: [opts.browserLogin ? "login" : "configure", ...withProfile] };
}

/** `region = x` per profile section from AWS config text; anything that is not a region name is skipped. */
export function parseAwsProfileRegions(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let current: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const sec = /^\s*\[\s*([^\]]+?)\s*\]\s*$/.exec(line);
    if (sec) {
      const s = sec[1]!;
      const p = /^profile\s+(\S+|"[^"]+")$/.exec(s);
      current = s === "default" ? "default" : p ? p[1]!.replace(/^"(.*)"$/, "$1") : undefined;
      if (current && !AWS_PROFILE_NAME_RE.test(current)) current = undefined;
      continue;
    }
    const kv = /^\s*region\s*=\s*(\S+)\s*$/.exec(line);
    if (current && kv && AWS_REGION_RE.test(kv[1]!)) out[current] = kv[1]!;
  }
  return out;
}

/**
 * Section names from AWS config text. `[default]` and `[profile x]` are
 * profiles; `[sso-session x]` and `[services x]` are not. Invalid names are
 * skipped rather than echoed.
 */
export function parseAwsProfileNames(text: string): string[] {
  const names = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*\[\s*([^\]]+?)\s*\]\s*$/.exec(line);
    if (!m) continue;
    const section = m[1]!;
    let name: string | undefined;
    if (section === "default") name = "default";
    else {
      const p = /^profile\s+(\S+|"[^"]+")$/.exec(section);
      if (p) name = p[1]!.replace(/^"(.*)"$/, "$1");
    }
    if (name && AWS_PROFILE_NAME_RE.test(name)) names.add(name);
    if (names.size >= MAX_PROFILES) break;
  }
  const list = [...names].filter((n) => n !== "default").sort((a, b) => a.localeCompare(b));
  return names.has("default") ? ["default", ...list] : list;
}

export function awsConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.AWS_CONFIG_FILE || path.join(os.homedir(), ".aws", "config");
}

export async function awsStatus(env: NodeJS.ProcessEnv = process.env, timeoutMs = 10_000): Promise<AwsStatus> {
  let configFile: AwsStatus["configFile"] = "missing";
  let profiles: string[] = [];
  let regions: Record<string, string> = {};
  const file = awsConfigPath(env);
  try {
    const st = fs.statSync(file);
    if (st.isFile() && st.size <= MAX_CONFIG_BYTES) {
      const text = fs.readFileSync(file, "utf8");
      profiles = parseAwsProfileNames(text);
      regions = parseAwsProfileRegions(text);
      configFile = "found";
    } else configFile = "unreadable";
  } catch (e) {
    configFile = (e as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable";
  }

  const cli: AwsStatus["cli"] = { installed: false };
  const resolved = resolveBinary("aws", env);
  if (resolved) {
    const v = await runProbe({ argv: [resolved, "--version"], cwd: os.tmpdir(), timeoutMs, baseEnv: env });
    if (v.exit.spawnError) cli.error = redactString(v.exit.spawnError).slice(0, 200);
    else {
      cli.installed = true;
      // aws-cli v2 prints its version on stdout ("aws-cli/2.x Python/..."); v1 used stderr.
      const text = `${v.stdout}\n${v.exit.stderr ?? ""}`;
      const first = text.split(/\r?\n/).map((l) => l.trim()).find((l) => /^aws-cli\//.test(l));
      if (first) cli.version = redactString(first.split(/\s+/)[0]!).slice(0, 40);
    }
  }
  return { cli, configFile, profiles, regions };
}

export interface ChatProbeResult {
  ok: boolean;
  /** First 200 chars of the reply (only on success). */
  reply?: string;
  usage?: { in: number; out: number };
  error?: string;
  ms: number;
}

export const CHAT_PROBE_PROMPT = "Reply with the single word OK.";

/**
 * How long "Test with one prompt" waits for a reply. An API answers in
 * seconds. An agent CLI starts a whole program first and, on a busy machine,
 * was measured at 46 s or more for a one-word reply (2026-12-04, Kiro CLI on
 * Windows), so 45 s reported a working tool as failed.
 */
export function chatProbeTimeoutMs(type: string | undefined): number {
  return type === "cli" ? 180_000 : 45_000;
}

/**
 * One short prompt, no tools, capped in time and in reply length.
 * `secrets`: stored values (keys, tokens) scrubbed out of an error message
 * before it is returned, on top of the pattern-based scrub.
 */
export async function chatProbe(provider: Provider, model: string, timeoutMs = 45_000, secrets: readonly string[] = []): Promise<ChatProbeResult> {
  const started = Date.now();
  const scrub = (s: string): string => redactString(s, { secrets: [...secrets] }).slice(0, 500);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let text = "";
  let usage: ChatProbeResult["usage"];
  try {
    for await (const ev of provider.stream({
      model,
      messages: [{ role: "user", content: CHAT_PROBE_PROMPT }] as never,
      signal: ctrl.signal,
    })) {
      if (ev.type === "text") {
        if (text.length < 200) text += ev.delta;
      } else if (ev.type === "token_usage") usage = { in: ev.in, out: ev.out };
      else if (ev.type === "error") return { ok: false, error: scrub(ev.message), ms: Date.now() - started };
    }
    if (ctrl.signal.aborted) return { ok: false, error: `No reply within ${Math.round(timeoutMs / 1000)} s.`, ms: Date.now() - started };
    const reply = text.trim().slice(0, 200);
    if (!reply) return { ok: false, error: "The model returned no text.", ms: Date.now() - started };
    return { ok: true, reply, ...(usage ? { usage } : {}), ms: Date.now() - started };
  } catch (e) {
    const msg = ctrl.signal.aborted ? `No reply within ${Math.round(timeoutMs / 1000)} s.` : (e as Error).message;
    return { ok: false, error: scrub(msg), ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}
