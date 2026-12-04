/**
 * server/specs/files.ts — the spec folder on disk:
 * <repoPath>/.kiro/specs/<name>/{requirements,design,tasks}.md + .spec-state.json.
 *
 * Every path is confined to the project's repoPath: the name must match
 * SPEC_NAME_RE, and each folder on the way (.kiro, specs, <name>) and each
 * file read is resolved with realpath and must stay inside the real repoPath,
 * so a symlink cannot point a read or a write outside the repo. A file that
 * resolves outside is treated as absent (reads) or refused (writes).
 *
 * The state file is written by the spec agent; a missing or invalid one reads
 * as an empty SpecState and is never an error.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { SPEC_DOCS, SPEC_DOC_FILE, SPEC_NAME_RE, SpecStateSchema, type SpecDoc, type SpecState } from "../../shared/types.js";

export const SPEC_STATE_FILE = ".spec-state.json";
/** A doc larger than this is not read (it would not render usefully, and it caps memory). */
export const SPEC_DOC_MAX_BYTES = 1_000_000;
const SPEC_STATE_MAX_BYTES = 256_000;

export class SpecPathError extends Error {
  readonly status = 400;
}

export const emptySpecState = (): SpecState => SpecStateSchema.parse({});

/** Folder name from a title: lower-case words joined by dashes, matching SPEC_NAME_RE. */
export function slugify(title: string, maxLen = 50): string {
  const s = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen)
    .replace(/-+$/g, "");
  return SPEC_NAME_RE.test(s) ? s : "spec";
}

/** `base`, else `base-2`, `base-3` ... : the first not in `taken` and not already a folder. */
export function uniqueName(base: string, taken: ReadonlySet<string>, exists: (name: string) => boolean = () => false): string {
  for (let n = 1; n < 10_000; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (!SPEC_NAME_RE.test(name)) break;
    if (!taken.has(name) && !exists(name)) return name;
  }
  throw new SpecPathError(`could not find a free spec name for "${base}"`);
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function realRepo(repoPath: string): string {
  try {
    return fs.realpathSync(repoPath);
  } catch {
    throw new SpecPathError(`project folder ${repoPath} does not exist`);
  }
}

function checkName(name: string): void {
  if (!SPEC_NAME_RE.test(name)) throw new SpecPathError(`invalid spec name "${name}"`);
}

/** The absolute spec folder (lexical; nothing is created or resolved). */
export function specDirFor(repoPath: string, name: string): string {
  checkName(name);
  return path.join(path.resolve(repoPath), ".kiro", "specs", name);
}

/** True when <repoPath>/.kiro/specs/<name> already exists (any kind of entry). */
export function specDirExists(repoPath: string, name: string): boolean {
  try {
    fs.lstatSync(specDirFor(repoPath, name));
    return true;
  } catch {
    return false;
  }
}

/**
 * Create <repoPath>/.kiro/specs/<name>/ one level at a time, refusing any
 * level that resolves outside the real repoPath, and write an empty
 * .spec-state.json when there is none. Returns the absolute folder.
 */
export function ensureSpecDir(repoPath: string, name: string): string {
  checkName(name);
  const root = realRepo(repoPath);
  let cur = root;
  for (const part of [".kiro", "specs", name]) {
    cur = path.join(cur, part);
    if (!fs.existsSync(cur)) {
      try {
        fs.mkdirSync(cur);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      }
    }
    const real = fs.realpathSync(cur);
    if (!isInside(root, real)) throw new SpecPathError(`${path.relative(root, cur)} resolves outside the project folder`);
    if (!fs.statSync(real).isDirectory()) throw new SpecPathError(`${path.relative(root, cur)} is not a folder`);
  }
  const dir = path.join(root, ".kiro", "specs", name);
  if (!fs.existsSync(path.join(dir, SPEC_STATE_FILE))) writeSpecState(repoPath, name, emptySpecState());
  return dir;
}

/** Resolve a file in the spec folder; undefined when absent or when it resolves outside the repo. */
function resolveInside(repoPath: string, name: string, file: string): string | undefined {
  let root: string;
  try {
    root = fs.realpathSync(repoPath);
  } catch {
    return undefined;
  }
  const p = path.join(root, ".kiro", "specs", name, file);
  let real: string;
  try {
    real = fs.realpathSync(p);
  } catch {
    return undefined;
  }
  if (!isInside(root, real)) return undefined;
  try {
    if (!fs.statSync(real).isFile()) return undefined;
  } catch {
    return undefined;
  }
  return real;
}

function readCapped(file: string, max: number): string | undefined {
  try {
    if (fs.statSync(file).size > max) return undefined;
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/** True when the doc's file exists inside the spec folder. */
export function specDocExists(repoPath: string, name: string, doc: SpecDoc): boolean {
  checkName(name);
  return resolveInside(repoPath, name, SPEC_DOC_FILE[doc]) !== undefined;
}

/** The three docs, fresh from disk; a missing / outside / oversize file is absent. */
export function readSpecDocs(repoPath: string, name: string): Partial<Record<SpecDoc, string>> {
  checkName(name);
  const out: Partial<Record<SpecDoc, string>> = {};
  for (const doc of SPEC_DOCS) {
    const file = resolveInside(repoPath, name, SPEC_DOC_FILE[doc]);
    if (!file) continue;
    const text = readCapped(file, SPEC_DOC_MAX_BYTES);
    if (text !== undefined) out[doc] = text;
  }
  return out;
}

/** .spec-state.json, fresh from disk; missing or invalid = empty state (never throws). */
export function readSpecState(repoPath: string, name: string): SpecState {
  try {
    checkName(name);
    const file = resolveInside(repoPath, name, SPEC_STATE_FILE);
    if (!file) return emptySpecState();
    const raw = readCapped(file, SPEC_STATE_MAX_BYTES);
    if (raw === undefined) return emptySpecState();
    const parsed = SpecStateSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : emptySpecState();
  } catch {
    return emptySpecState();
  }
}

/** Write .spec-state.json atomically (temp file + rename inside the spec folder). */
export function writeSpecState(repoPath: string, name: string, state: SpecState): void {
  checkName(name);
  const root = realRepo(repoPath);
  const dir = path.join(root, ".kiro", "specs", name);
  let realDir: string;
  try {
    realDir = fs.realpathSync(dir);
  } catch {
    throw new SpecPathError(`spec folder .kiro/specs/${name} does not exist`);
  }
  if (!isInside(root, realDir)) throw new SpecPathError(`.kiro/specs/${name} resolves outside the project folder`);
  const valid = SpecStateSchema.parse(state);
  const target = path.join(realDir, SPEC_STATE_FILE);
  const tmp = path.join(realDir, `${SPEC_STATE_FILE}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(valid, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, target);
}
