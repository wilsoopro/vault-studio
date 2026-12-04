/**
 * server/skills-import.ts — Settings > Skills: "Import my skills".
 *
 * A user's own skills (the Kiro / Kiro Crew format: one folder per skill with
 * SKILL.md and optional references/, templates/, scripts/) are imported into
 * the accepted-skills store, after a review step, so chats use them. Routes,
 * all on the token-gated /api router:
 *
 *   POST /skills/import?dryRun=1  {dir}                    -> SkillImportPreview (writes nothing)
 *   POST /skills/import           {dir, names?, replace?}  -> SkillImportResult
 *   POST /skills/:name/enable     {enabled}                -> {ok, skills}
 *   GET  /skills/import/locations                          -> {locations} (existing usual skill folders)
 * GET /skills (the list, with source/enabled/bytes) and DELETE /skills/:name
 * stay in server/evolve/api.ts and cover imported skills too.
 *
 * `dir` is ONE skill folder (it holds SKILL.md) or a folder of skill folders
 * (each child holding SKILL.md); which one is detected.
 *
 * Security decisions:
 *  - THE ONE OUTSIDE-ROOTS EXCEPTION: `dir` may be outside every workspace
 *    root, because skills usually live under ~/.kiro (a hidden settings
 *    folder the Folders picker refuses). The access is READ-ONLY and narrow:
 *    only SKILL.md and the .md files under references/ and templates/ are
 *    ever opened (server/evolve/skill-dirs.ts), nothing is followed (a
 *    symlinked `dir` itself, a symlinked child or any symlink in what would
 *    be imported is refused; every file is opened O_NOFOLLOW), and the
 *    refusals are checked on the typed path AND its real path.
 *  - Still refused, as for a workspace root: the whole disk, the home folder
 *    itself or a folder holding it, the Vault Studio data home (inside or
 *    holding it), every credential folder (.ssh, .aws, .gnupg, kiro's login
 *    database, gh) and any other hidden folder under the home. Only ~/.kiro
 *    is let through, and only for this read.
 *  - Caps: SKILL.md <= 32 KiB, <= 128 KiB of text per skill, <= 100 skills per
 *    import, names [a-z0-9][a-z0-9-]{0,63}. Binary files, frame markers and
 *    lines that read like system-prompt overrides refuse a skill.
 *  - An import is re-scanned (the dry run is never trusted), copied into a
 *    temp folder in the data home, renamed into skills/<name>/ (one atomic
 *    rename per skill, recorded as a server write so a running self-build
 *    does not trip its tamper guard), and only then added to the manifest
 *    with the tree hash of exactly the copied text. A later edit of the copy
 *    stops it being injected (skills.ts).
 *  - 30 scans per minute. Logs carry counts, never paths or skill text.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Request, Response, Router } from "express";
import { z } from "zod/v3";
import type { SkillImportFound, SkillImportPreview, SkillImportResult, SkillImportSkipped } from "../shared/types.js";
import { SKILL_IMPORT_PREVIEW_LINES, SKILL_IMPORT_PREVIEW_MAX_CHARS } from "../shared/types.js";
import { RateLimiter } from "./automations/webhook.js";
import { serverWrite } from "./builds/server-writes.js";
import { CATALOG_DIR } from "./catalog.js";
import { isWithin, lexists, plannedRealPath, realpathOrUndefined } from "./fs-guard.js";
import { sensitivePaths } from "./providers/cli/kiro-agent.js";
import {
  IMPORTED_SKILL_NAME_RE,
  SKILL_MD,
  parseSkillHeader,
  readSkillTree,
  skillTreeSha256,
  type SkillTextFile,
} from "./evolve/skill-dirs.js";
import { isValidSkillName, listSkills, recordImportedSkills, setSkillEnabled, skillNameTaken } from "./evolve/skills.js";

/** Most skills one import (or dry run) takes. */
export const SKILL_IMPORT_MAX_SKILLS = 100;
/** Most child folders looked at in a folder of skills. */
const MAX_CHILDREN = 1000;
/** Scans (dry runs + imports) per rolling minute. */
export const SKILL_IMPORTS_PER_MIN = 30;
const PATH_MAX = 4096;

const CASE_FOLD = process.platform === "darwin" || process.platform === "win32";
const fold = (p: string): string => (CASE_FOLD ? p.toLowerCase() : p);
/** The lexical and real forms of `p`, case-folded (as folders.ts compares). */
function forms(p: string): string[] {
  return [...new Set([fold(path.resolve(p)), fold(plannedRealPath(p))])];
}

export interface SkillImportDeps {
  skillsDir: string;
  skillsManifestJson: string;
  dataHome: string;
  /** Default os.homedir(); tests point it at a fixture home. */
  userHome?: string;
  /** Default the bundled catalogue; a skill imported from inside it is recorded as source "catalog". */
  catalogDir?: string;
  log?: (msg: string) => void;
}

/**
 * Why `p` may not be read as a skills folder, or null. Checked on every form
 * of the path (typed and real). See the file comment for the rules and the
 * one ~/.kiro exception.
 */
export function skillDirRefusal(p: string, dataHome: string, userHome: string = os.homedir()): string | null {
  const pf = forms(p);
  const homes = forms(userHome);
  const kiro = forms(path.join(userHome, ".kiro"));
  // Every credential/settings path kiro and the Files view refuse, except ~/.kiro itself.
  const credentials = [...new Set(sensitivePaths(dataHome, userHome).flatMap(forms))].filter((c) => !kiro.includes(c));
  const dataHomes = forms(dataHome);
  for (const f of pf) {
    if (path.parse(f).root === f) return "is the whole disk; pick a skills folder";
    if (homes.includes(f)) return "is your home folder; pick the skills folder inside it";
    if (homes.some((h) => isWithin(h, f))) return "holds your home folder; pick the skills folder inside your home";
    if (dataHomes.some((d) => isWithin(f, d) || isWithin(d, f))) return "is (or holds) the Vault Studio data home; pick your own skills folder";
    if (credentials.some((c) => isWithin(f, c))) return "is a credential or settings folder";
    const hidden = homes.some((h) => {
      if (!isWithin(f, h)) return false;
      const first = path.relative(h, f).split(path.sep)[0] ?? "";
      return first.startsWith(".") && first !== ".kiro";
    });
    if (hidden) return "is a hidden folder under your home folder (only ~/.kiro is allowed for skills)";
  }
  return null;
}

/** A found skill plus the bytes that would be copied (internal). */
interface Candidate extends SkillImportFound {
  files_: SkillTextFile[];
  sha256: string;
  source: "imported" | "catalog";
}

type ScanResult = { ok: true; found: Candidate[]; skipped: SkillImportSkipped[] } | { ok: false; status: 400 | 403 | 404; error: string };

/**
 * Scan `input` (a skill folder or a folder of skill folders). Reads only what
 * readSkillTree reads; writes nothing. Never throws for a bad folder.
 */
export function scanSkillDir(input: string, deps: SkillImportDeps): ScanResult {
  const userHome = deps.userHome ?? os.homedir();
  if (typeof input !== "string" || input.length === 0 || input.length > PATH_MAX || input.includes("\0")) return { ok: false, status: 400, error: "dir is not a valid folder path" };
  if (!path.isAbsolute(input)) return { ok: false, status: 400, error: "dir must be an absolute path" };
  const typed = path.resolve(input);
  // Refused before existence is looked at (no "does it exist" answer for a credential folder).
  const before = skillDirRefusal(typed, deps.dataHome, userHome);
  if (before) return { ok: false, status: 403, error: `that folder ${before}` };
  let st: fs.Stats;
  try {
    st = fs.lstatSync(typed);
  } catch {
    return { ok: false, status: 404, error: "no such folder" };
  }
  if (st.isSymbolicLink()) return { ok: false, status: 400, error: "that path is a symbolic link; give the real folder (links are not followed)" };
  if (!st.isDirectory()) return { ok: false, status: 400, error: "that path is not a folder" };
  const real = realpathOrUndefined(typed);
  if (!real) return { ok: false, status: 404, error: "no such folder" };
  const after = skillDirRefusal(real, deps.dataHome, userHome);
  if (after) return { ok: false, status: 403, error: `that folder ${after}` };

  const skipped: SkillImportSkipped[] = [];
  let candidates: string[];
  if (lexists(path.join(real, SKILL_MD))) {
    candidates = [real];
  } else {
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(real, { withFileTypes: true });
    } catch {
      return { ok: false, status: 403, error: "that folder cannot be read" };
    }
    candidates = [];
    // Review W3: a folder of skills may be outside every workspace root (the
    // one outside-roots exception), so the names of children that are NOT
    // skills (no SKILL.md, or a link that is never followed) are only
    // counted, never listed. Paths are reported only for real skill candidates.
    let noSkillMd = 0;
    let links = 0;
    const sorted = dirents.filter((d) => !d.name.startsWith(".")).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const d of sorted.slice(0, MAX_CHILDREN)) {
      const child = path.join(real, d.name);
      if (d.isSymbolicLink()) links++;
      else if (!d.isDirectory()) continue;
      else if (!lexists(path.join(child, SKILL_MD))) noSkillMd++;
      else if (candidates.length >= SKILL_IMPORT_MAX_SKILLS) skipped.push({ dir: child, reason: `over the ${SKILL_IMPORT_MAX_SKILLS}-skill limit for one import` });
      else candidates.push(child);
    }
    const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
    if (noSkillMd > 0) skipped.push({ dir: real, reason: `${plural(noSkillMd, "folder", "folders")} without SKILL.md (not listed)` });
    if (links > 0) skipped.push({ dir: real, reason: `${plural(links, "symbolic link", "symbolic links")} (not followed, not listed)` });
    if (sorted.length > MAX_CHILDREN) skipped.push({ dir: real, reason: `only the first ${MAX_CHILDREN} entries were looked at` });
  }
  const catalogReal = realpathOrUndefined(deps.catalogDir ?? CATALOG_DIR);
  const found: Candidate[] = [];
  const byName = new Map<string, string>();
  for (const dir of candidates) {
    const one = scanOne(dir, deps, catalogReal);
    if ("reason" in one) {
      skipped.push(one);
      continue;
    }
    const clash = byName.get(one.name);
    if (clash) {
      skipped.push({ dir, reason: `same skill name "${one.name}" as ${clash}` });
      continue;
    }
    byName.set(one.name, dir);
    found.push(one);
  }
  return { ok: true, found, skipped };
}

/** Read and check one skill folder: a Candidate, or why it is skipped. */
function scanOne(dir: string, deps: SkillImportDeps, catalogReal: string | undefined): Candidate | SkillImportSkipped {
  const tree = readSkillTree(dir);
  if (!tree.ok) return { dir, reason: tree.reason };
  const header = parseSkillHeader(tree.files[0]!.bytes.toString("utf8"));
  const name = header.name ?? path.basename(dir);
  if (!IMPORTED_SKILL_NAME_RE.test(name) || !isValidSkillName(name)) {
    return { dir, reason: `the skill name ${JSON.stringify(name.slice(0, 80))} is not valid (lower-case letters, digits and dashes, up to 64)` };
  }
  const warnings = [...tree.notImported];
  if (header.nameFrom === "heading") warnings.push("no frontmatter name: named from its first heading");
  else if (!header.name) warnings.push("no frontmatter name or heading: named after its folder");
  if (!header.description) warnings.push("no description in the frontmatter");
  return {
    name,
    dir,
    ...(header.description ? { description: header.description } : {}),
    bytes: tree.total,
    files: tree.files.map((f) => f.rel),
    warnings,
    conflict: skillNameTaken(deps.skillsDir, deps.skillsManifestJson, name),
    skillMdHead: skillMdHead(tree.files[0]!.bytes.toString("utf8")),
    files_: tree.files,
    sha256: skillTreeSha256(tree.files),
    source: catalogReal && isWithin(dir, catalogReal) ? "catalog" : "imported",
  };
}

/** The first SKILL_IMPORT_PREVIEW_LINES lines of a SKILL.md (capped), for the review step. */
export function skillMdHead(text: string): string {
  const all = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const head = all.split("\n").slice(0, SKILL_IMPORT_PREVIEW_LINES).join("\n").slice(0, SKILL_IMPORT_PREVIEW_MAX_CHARS);
  return head.length < all.length ? `${head}\n…` : head;
}

/** The public shape of a candidate (no bytes, no hash). */
function publicFound(c: Candidate): SkillImportFound {
  const { files_: _f, sha256: _s, source: _src, ...rest } = c;
  return rest;
}

/** Where import temp folders live: in the data home (same filesystem as skills/), never inside skills/. */
const TMP_DIR = ".skills-import";

/** A placed skill: keep it (drop the replaced copy) or undo it (put the replaced copy back). */
interface Placed {
  /** The manifest now records the new copy: delete the old one kept aside. */
  commit(): void;
  /** The manifest write failed: take the new copy out and put the old one back. */
  undo(): void;
}

/**
 * Move each path in `moved` back from where it was put aside (newest first),
 * then drop the emptied trash folder. If a move back fails the trash folder is
 * kept, so the old copy is still on disk under `<home>/.skills-import/`.
 */
function restoreAside(moved: readonly { from: string; to: string }[], trash: string | undefined): void {
  for (const m of [...moved].reverse()) serverWrite(m.from, () => fs.renameSync(m.to, m.from), { fromFile: m.to });
  if (trash) fs.rmSync(trash, { recursive: true, force: true });
}

/**
 * Copy one candidate's checked bytes into `skills/<name>/` atomically: write
 * a temp folder, move any existing skill of the name aside into a trash
 * folder (replace), then rename the temp folder into place. If that rename
 * fails the old copy is moved back, so a failed replace never loses it (and
 * its manifest entry, untouched, still matches). The trash is only deleted by
 * `commit()`, once the manifest records the new copy. Every change to skills/
 * is a recorded server write. Writes exactly the bytes that were checked.
 */
function placeSkill(c: Candidate, deps: SkillImportDeps, replace: boolean): Placed {
  const tmpRoot = path.join(deps.dataHome, TMP_DIR);
  fs.mkdirSync(tmpRoot, { recursive: true, mode: 0o700 });
  // A planted symlink here would send the temp writes elsewhere: refuse it.
  const rootSt = fs.lstatSync(tmpRoot);
  if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) throw Object.assign(new Error("the import temp folder is not a plain folder"), { code: "ENOTDIR" });
  fs.mkdirSync(deps.skillsDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(tmpRoot, `${c.name}-`));
  try {
    for (const f of c.files_) {
      const out = path.join(tmp, ...f.rel.split("/"));
      if (!isWithin(out, tmp)) throw new Error("a file path left the skill folder");
      fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 });
      fs.writeFileSync(out, f.bytes, { flag: "wx", mode: 0o600 });
    }
    const target = path.join(deps.skillsDir, c.name);
    // What was moved aside (replace): an Evolve `<name>.md` and/or the old folder.
    const moved: { from: string; to: string }[] = [];
    let trash: string | undefined;
    try {
      if (replace) {
        for (const old of [path.join(deps.skillsDir, `${c.name}.md`), target]) {
          if (!lexists(old)) continue;
          trash ??= fs.mkdtempSync(path.join(tmpRoot, "old-"));
          const aside = path.join(trash, path.basename(old));
          serverWrite(old, () => fs.renameSync(old, aside), { absent: true });
          moved.push({ from: old, to: aside });
        }
      }
      // rename() refuses to replace a non-empty folder, so a skill created in
      // the meantime is never overwritten without `replace`.
      serverWrite(target, () => fs.renameSync(tmp, target), { fromFile: tmp });
    } catch (err) {
      try {
        restoreAside(moved, trash);
      } catch {
        deps.log?.("[skills] a replaced skill could not be moved back; its old copy is kept in the import temp folder");
      }
      throw err;
    }
    return {
      commit: () => {
        try {
          if (trash) fs.rmSync(trash, { recursive: true, force: true });
        } catch {
          deps.log?.("[skills] could not delete a replaced skill's old copy from the import temp folder");
        }
      },
      undo: () => {
        serverWrite(target, () => fs.rmSync(target, { recursive: true, force: true }), { absent: true });
        restoreAside(moved, trash);
      },
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Import the selected candidates. Re-scans `dir`; the dry run is never trusted. */
export function importSkills(
  input: { dir: string; names?: readonly string[]; replace?: boolean },
  deps: SkillImportDeps,
): { ok: true; result: SkillImportResult } | { ok: false; status: 400 | 403 | 404 | 500; error: string } {
  const scan = scanSkillDir(input.dir, deps);
  if (!scan.ok) return scan;
  const skipped = [...scan.skipped];
  let chosen = scan.found;
  if (input.names) {
    const want = new Set(input.names);
    chosen = scan.found.filter((c) => want.has(c.name));
    for (const n of want) if (!scan.found.some((c) => c.name === n)) skipped.push({ dir: n, reason: "not found in that folder" });
  }
  const placed: { c: Candidate; p: Placed }[] = [];
  for (const c of chosen) {
    const taken = skillNameTaken(deps.skillsDir, deps.skillsManifestJson, c.name);
    if (taken && !input.replace) {
      skipped.push({ dir: c.dir, reason: `a skill named "${c.name}" already exists (import again with replace)` });
      continue;
    }
    try {
      placed.push({ c, p: placeSkill(c, deps, Boolean(input.replace)) });
    } catch (err) {
      skipped.push({ dir: c.dir, reason: `could not be copied (${(err as NodeJS.ErrnoException).code ?? "error"})` });
    }
  }
  try {
    if (placed.length > 0) {
      recordImportedSkills(
        deps.skillsManifestJson,
        placed.map(({ c }) => ({ name: c.name, sha256: c.sha256, source: c.source, ...(c.description ? { description: c.description } : {}) })),
      );
    }
  } catch {
    // No manifest entry = never injected; take the copies out again (and put
    // any replaced copy back) so no orphan folder is left and nothing is lost.
    for (const { p } of placed) {
      try {
        p.undo();
      } catch {
        deps.log?.("[skills] could not undo one skill copy after the manifest write failed");
      }
    }
    return { ok: false, status: 500, error: "could not save the skills manifest; nothing was imported" };
  }
  for (const { p } of placed) p.commit();
  return { ok: true, result: { imported: placed.map(({ c }) => c.name), found: scan.found.map(publicFound), skipped } };
}

const ImportBody = z
  .object({
    dir: z.string().min(1).max(PATH_MAX),
    names: z.array(z.string().max(64)).max(SKILL_IMPORT_MAX_SKILLS).optional(),
    replace: z.boolean().optional(),
  })
  .strict();
const EnableBody = z.object({ enabled: z.boolean() }).strict();

/** The usual places skills live, for the import form's shortcuts (only existing folders are returned). */
export function skillLocations(deps: SkillImportDeps): { path: string; label: string }[] {
  const home = deps.userHome ?? os.homedir();
  const out: { path: string; label: string }[] = [];
  const add = (p: string, label: string): void => {
    try {
      // lstat: a symlinked skills folder is not offered (the scan refuses it).
      if (fs.lstatSync(p).isDirectory() && skillDirRefusal(p, deps.dataHome, home) === null) out.push({ path: p, label });
    } catch {
      /* absent */
    }
  };
  add(path.join(home, ".kiro", "skills"), "Kiro skills (~/.kiro/skills)");
  add(path.join(home, ".kiro", "crew", "skills"), "Kiro Crew skills (~/.kiro/crew/skills)");
  add(path.join(deps.catalogDir ?? CATALOG_DIR, "skills"), "Studio's bundled catalogue skills");
  return out;
}

/** Mount the import / enable / locations routes on the (token-gated) /api router. */
export function registerSkillImportRoutes(api: Router, deps: SkillImportDeps): void {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const limiter = new RateLimiter();
  const bad = (res: Response, status: number, error: string): void => void res.status(status).json({ error });
  const issues = (e: z.ZodError): string => e.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");

  api.get("/skills/import/locations", (_req, res) => {
    res.json({ locations: skillLocations(deps) });
  });

  api.post("/skills/import", (req: Request, res: Response) => {
    const parsed = ImportBody.safeParse(req.body ?? {});
    if (!parsed.success) return bad(res, 400, issues(parsed.error));
    if (!limiter.tryAcquire("scan", SKILL_IMPORTS_PER_MIN)) return bad(res, 429, "rate limit exceeded");
    const dryRun = req.query.dryRun === "1" || req.query.dryRun === "true";
    if (dryRun) {
      const scan = scanSkillDir(parsed.data.dir, deps);
      if (!scan.ok) return bad(res, scan.status, scan.error);
      log(`[skills] import dry run: ${scan.found.length} found, ${scan.skipped.length} skipped`);
      const body: SkillImportPreview = { found: scan.found.map(publicFound), skipped: scan.skipped };
      return void res.json(body);
    }
    const r = importSkills(parsed.data, deps);
    if (!r.ok) return bad(res, r.status, r.error);
    log(`[skills] imported ${r.result.imported.length} skill(s), ${r.result.skipped.length} skipped`);
    res.json(r.result);
  });

  api.post("/skills/:name/enable", (req, res) => {
    const name = String(req.params.name);
    if (!isValidSkillName(name)) return bad(res, 400, "invalid skill name");
    const parsed = EnableBody.safeParse(req.body ?? {});
    if (!parsed.success) return bad(res, 400, issues(parsed.error));
    if (!setSkillEnabled(deps.skillsManifestJson, name, parsed.data.enabled)) return bad(res, 404, "unknown skill (only an accepted or imported skill can be enabled or disabled)");
    res.json({ ok: true, skills: listSkills(deps.skillsDir, deps.skillsManifestJson) });
  });
}
