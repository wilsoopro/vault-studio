#!/usr/bin/env node
/**
 * scripts/leak-scan.mjs — fail (exit 1) if the repo contains any
 * personal/employer-internal strings. Wired into `npm test`.
 *
 * Usage: node scripts/leak-scan.mjs [folder] [--distribution]
 *
 * Design notes:
 * - The scanner must not itself embed a forbidden literal (that would be the
 *   very leak it guards against), so the current user's login and home path are
 *   derived at runtime from the OS rather than hardcoded.
 * - Only source-ish files are scanned; node_modules, build output, the lockfile
 *   and this scanner are skipped.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SELF = fileURLToPath(import.meta.url);
const cliArgs = process.argv.slice(2);
// --distribution: the tree is about to be packaged and handed out, so private
// app data inside it is an error. Without it (every `npm test`) that folder is
// only skipped, so someone who ran `npm start` here can still run the tests.
const DISTRIBUTION_FLAG = "--distribution";
const forDistribution = cliArgs.includes(DISTRIBUTION_FLAG);
// An optional path argument overrides the scan root (used by the test suite).
const rootArg = cliArgs.find((a) => a !== DISTRIBUTION_FLAG);
const scanRoot = rootArg ? path.resolve(rootArg) : repoRoot;

// .desktop-data is the app's private data, made by `npm start` in this folder
// and ignored by git: it is not source, so it is never read or printed here.
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", ".vitest", ".desktop-data"]);
// The lockfile is NO LONGER skipped: it previously hid the CodeArtifact mirror
// leak (account id in every `resolved` URL). It must be scanned like any source.
const SKIP_FILES = new Set();
const SCAN_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".ndjson", ".md", ".html", ".css", ".txt", ".yml", ".yaml", ".py"]);
// Extensionless files worth scanning (license/notice/etc.).
const SCAN_NAMES = new Set(["LICENSE", "NOTICE", ".gitignore"]);

// Shared, non-personal account names used by hosted build machines, containers
// and default OS images. Lower-case; compared case-insensitively.
const GENERIC_LOGINS = new Set([
  "runner", "runneradmin", "root", "node", "ubuntu", "user", "admin", "administrator",
  "build", "builder", "circleci", "vsts", "jenkins", "gitlab-runner", "codespace", "vscode", "docker",
]);

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Build the rule set. Each rule has a label, a RegExp and an optional `only` set of file names. */
function buildRules() {
  const rules = [
    { label: "internal a2z host", re: /[a-z0-9.-]+\.a2z\.com/i },
    { label: "corp.amazon host", re: /\bcorp\.amazon\b/i },
    // AWS CodeArtifact mirror hosts embed an account id and are never public.
    { label: "codeartifact host", re: /[a-z0-9-]+\.d\.codeartifact\.[a-z0-9-]+\.amazonaws\.com/i },
    { label: "internal tool name", re: /\b(midway|isengard|conduit|brazil|harmony|ada)\b/i },
    // Overhaul review m7: an internal installer command. Only the command
    // shape: the bare word also names the wrapper-passthrough folder
    // (~/.toolbox) the CLI engines link for a tool-manager shim.
    { label: "internal installer command", re: /\btoolbox\s+(install|update|upgrade)\b/i },
    { label: "local home path", re: /\/local\/home\b/ },
    { label: "12-digit account id", re: /\b\d{12}\b/ },
    // An AWS access key id is always a secret and never belongs in the repo.
    { label: "aws access key id", re: /\bAKIA[0-9A-Z]{16}\b/ },
    // Site codes like XYZ1 (exactly three uppercase letters + one digit).
    { label: "site code", re: /\b[A-Z]{3}\d\b/ },
    // An employer-scoped npm name implies ownership and cannot be published.
    // Only the package manifests: docs may name the scope when explaining it.
    { label: "employer npm scope", re: /@amzn\//i, only: new Set(["package.json", "package-lock.json"]) },
    // A private agent host's home folder (as a path segment, with or without a slash after it).
    { label: "private agent home folder", re: /(?<![\w-])\.aki(?![\w-])/i },
  ];

  // Current user's login (derived, not hardcoded) and their home dir.
  // A shared service login (a CI build machine's "runner", a container's
  // "root"/"node") is an ordinary English word, not a person: banning it made
  // the scan fail on every hosted build while passing on every laptop. Those
  // logins, and the home folders named after them, are not personal data.
  // LEAK_SCAN_LOGIN / LEAK_SCAN_HOME override the derived values (test suite).
  const user = process.env.LEAK_SCAN_LOGIN ?? os.userInfo().username;
  const personal = Boolean(user) && user.length >= 3 && !GENERIC_LOGINS.has(user.toLowerCase());
  if (personal) {
    rules.push({ label: "current user login", re: new RegExp(`\\b${escapeRegex(user)}\\b`) });
  }
  const home = process.env.LEAK_SCAN_HOME ?? os.homedir();
  if (personal && home && home.startsWith("/")) {
    rules.push({ label: "home path", re: new RegExp(escapeRegex(home) + "\\b") });
  }
  return rules;
}

const RULES = buildRules();

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      yield* walk(full);
    } else if (entry.isFile()) {
      yield full;
    }
  }
}

function shouldScan(file) {
  if (file === SELF) return false;
  const base = path.basename(file);
  if (SKIP_FILES.has(base)) return false;
  if (SCAN_NAMES.has(base)) return true;
  return SCAN_EXTS.has(path.extname(file));
}

const findings = [];
if (forDistribution && fs.existsSync(path.join(scanRoot, ".desktop-data"))) {
  console.error("leak-scan FAILED: private .desktop-data exists in the scan root. Scan a source-only staging copy before distribution.");
  process.exit(1);
}
for (const file of walk(scanRoot)) {
  if (!shouldScan(file)) continue;
  const rel = path.relative(scanRoot, file);
  const lines = fs.readFileSync(file, "utf8").split("\n");
  const base = path.basename(file);
  for (let i = 0; i < lines.length; i++) {
    for (const rule of RULES) {
      // A rule with `only` applies to those file names and nowhere else.
      if (rule.only && !rule.only.has(base)) continue;
      const m = rule.re.exec(lines[i]);
      if (m) findings.push(`${rel}:${i + 1}: [${rule.label}] ${m[0]}`);
    }
  }
}

if (findings.length > 0) {
  console.error("leak-scan FAILED — forbidden patterns found:");
  for (const f of findings) console.error("  " + f);
  process.exit(1);
}
console.log("leak-scan OK — no forbidden patterns found.");
process.exit(0);
