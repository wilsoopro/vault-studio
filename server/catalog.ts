/**
 * server/catalog.ts — the read-only skills/steering catalogue (wave 7, #27).
 *
 * The repo ships a small, generic catalogue in `catalog/`: steering guides
 * (working-discipline rules) and skills (reusable procedures), indexed by
 * `catalog/manifest.json` with a sha256 per file. The Lessons overlay lists
 * them and shows each one's text so the user can read it and copy it into
 * their own agent setup.
 *
 *   GET /api/catalog       {version, entries: CatalogEntry[], problems}
 *   GET /api/catalog/:id   {entry, text}
 *
 * Security decisions:
 *  - READ-ONLY. There is no install, write or delete route (the old
 *    dashboard's installer wrote into the user's agent config; that is not
 *    ported). Nothing here touches the data home or any user folder.
 *  - Integrity: an entry's file must be a REGULAR file (lstat: a symlink is
 *    refused) whose realpath is inside the catalogue folder, at most
 *    CATALOG_MAX_FILE_BYTES, and whose sha256 matches the manifest. Anything
 *    else is listed as unverified with a reason, and its text is NOT served
 *    (409): a changed file is not passed off as the bundled one.
 *  - The manifest is validated entry by entry (id, kind, path shape); a bad
 *    entry is dropped with a problem line and never echoes file content.
 *  - Served text is cleaned (control and bidi characters removed, newlines
 *    kept) and redacted. The browser renders it as plain text, never as
 *    markdown or HTML, so it cannot carry an image, a link or markup.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Router } from "express";
import { z } from "zod/v3";
import type { CatalogEntry } from "../shared/types.js";
import { isWithin, lstatOrUndefined, readFileNoFollow, realpathOrUndefined } from "./fs-guard.js";
import { redactString, secretList, type SecretSource } from "./redact.js";

/** The bundled catalogue folder (repo `catalog/`). */
export const CATALOG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "catalog");
/** Largest catalogue file served (64 KiB): a steering guide or skill is a page or two. */
export const CATALOG_MAX_FILE_BYTES = 64 * 1024;
/** Largest manifest read, and the most entries listed. */
const MANIFEST_MAX_BYTES = 256 * 1024;
const MAX_ENTRIES = 200;

const CatalogIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const ManifestEntrySchema = z.object({
  id: CatalogIdSchema,
  kind: z.enum(["skill", "steering"]),
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(400),
  path: z.string().min(1).max(300),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
type ManifestEntry = z.infer<typeof ManifestEntrySchema>;

/** Control characters (newline and tab kept) and Unicode bidi/format controls. */
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

/** One line, no control characters, capped (manifest titles and descriptions). */
function plain(s: string, max: number): string {
  return s.replace(CONTROL_RE, "").replace(/\s+/g, " ").trim().slice(0, max);
}

interface Loaded {
  version: string;
  entries: { manifest: ManifestEntry; entry: CatalogEntry }[];
  problems: string[];
}

/**
 * Check one entry's file. Returns the bytes when every rule holds, or why not
 * (the reason never includes file content).
 */
function checkFile(dir: string, realDir: string, m: ManifestEntry): { bytes: Buffer } | { problem: string } {
  if (path.isAbsolute(m.path) || m.path.includes("\0") || m.path.split(/[\\/]/).includes("..")) return { problem: "its path is not inside the catalogue folder" };
  const abs = path.resolve(dir, m.path);
  if (!isWithin(abs, dir)) return { problem: "its path is not inside the catalogue folder" };
  const st = lstatOrUndefined(abs);
  if (!st) return { problem: "its file is missing" };
  if (!st.isFile()) return { problem: st.isSymbolicLink() ? "its file is a symbolic link" : "its file is not a regular file" };
  if (st.size > CATALOG_MAX_FILE_BYTES) return { problem: `its file is larger than ${CATALOG_MAX_FILE_BYTES / 1024} KiB` };
  const real = realpathOrUndefined(abs);
  if (!real || !isWithin(real, realDir)) return { problem: "its path is not inside the catalogue folder" };
  let text: string | undefined;
  try {
    text = readFileNoFollow(abs);
  } catch {
    text = undefined;
  }
  if (text === undefined) return { problem: "its file could not be read" };
  const bytes = Buffer.from(text, "utf8");
  if (crypto.createHash("sha256").update(bytes).digest("hex") !== m.sha256) return { problem: "its file has changed since the manifest was written" };
  return { bytes };
}

function load(dir: string): Loaded {
  const problems: string[] = [];
  const root = path.resolve(dir);
  const realDir = realpathOrUndefined(root);
  const manifestPath = path.join(root, "manifest.json");
  const st = lstatOrUndefined(manifestPath);
  if (!realDir || !st || !st.isFile() || st.size > MANIFEST_MAX_BYTES) {
    return { version: "", entries: [], problems: ["the catalogue manifest is missing, not a regular file, or too large"] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileNoFollow(manifestPath) ?? "");
  } catch {
    return { version: "", entries: [], problems: ["the catalogue manifest is not valid JSON"] };
  }
  const top = z.object({ version: z.string().max(40), entries: z.array(z.unknown()).max(1000) }).safeParse(raw);
  if (!top.success) return { version: "", entries: [], problems: ["the catalogue manifest has the wrong shape (expected {version, entries})"] };
  const seen = new Set<string>();
  const entries: Loaded["entries"] = [];
  top.data.entries.forEach((e, i) => {
    if (entries.length >= MAX_ENTRIES) return;
    const m = ManifestEntrySchema.safeParse(e);
    if (!m.success) {
      problems.push(`manifest entry ${i + 1} is invalid (${m.error.issues[0]?.path.join(".") ?? "shape"}) and was skipped`);
      return;
    }
    if (seen.has(m.data.id)) {
      problems.push(`manifest entry ${i + 1} repeats the id "${m.data.id}" and was skipped`);
      return;
    }
    seen.add(m.data.id);
    const check = checkFile(root, realDir, m.data);
    entries.push({
      manifest: m.data,
      entry: {
        id: m.data.id,
        kind: m.data.kind,
        title: plain(m.data.title, 120),
        description: plain(m.data.description, 400),
        bytes: "bytes" in check ? check.bytes.length : 0,
        sha256: m.data.sha256,
        verified: "bytes" in check,
        ...("problem" in check ? { problem: check.problem } : {}),
      },
    });
  });
  return { version: plain(top.data.version, 40), entries, problems };
}

/** The catalogue in `dir`: every manifest entry with its verification state. Never throws. */
export function loadCatalog(dir: string): { version: string; entries: CatalogEntry[]; problems: string[] } {
  const l = load(dir);
  return { version: l.version, entries: l.entries.map((e) => e.entry), problems: l.problems };
}

/** One entry's cleaned, redacted text, or why it is not served. Never throws. */
export function readCatalogText(
  dir: string,
  id: string,
  secrets: SecretSource = [],
): { ok: true; entry: CatalogEntry; text: string } | { ok: false; status: 400 | 404 | 409; error: string } {
  if (!CatalogIdSchema.safeParse(id).success) return { ok: false, status: 400, error: "a catalogue id is lower-case letters, digits and dashes" };
  const l = load(dir);
  const hit = l.entries.find((e) => e.entry.id === id);
  if (!hit) return { ok: false, status: 404, error: "no catalogue entry with that id" };
  const root = path.resolve(dir);
  const realDir = realpathOrUndefined(root);
  // Checked again for the read itself (a swap after the listing is caught).
  const check = realDir ? checkFile(root, realDir, hit.manifest) : { problem: "the catalogue folder is missing" };
  if ("problem" in check) return { ok: false, status: 409, error: `"${id}" is not served: ${check.problem}` };
  const text = redactString(check.bytes.toString("utf8").replace(/\r\n?/g, "\n").replace(CONTROL_RE, ""), { secrets: secretList(secrets) });
  return { ok: true, entry: hit.entry, text };
}

/** Mount the two GET routes on the (token-gated) /api router. */
export function registerCatalogRoutes(api: Router, opts: { dir?: string; secrets?: SecretSource } = {}): void {
  const dir = opts.dir ?? CATALOG_DIR;
  api.get("/catalog", (_req, res) => {
    res.json(loadCatalog(dir));
  });
  api.get("/catalog/:id", (req, res) => {
    const r = readCatalogText(dir, String(req.params.id), opts.secrets);
    if (!r.ok) {
      res.status(r.status).json({ error: r.error });
      return;
    }
    res.json({ entry: r.entry, text: r.text });
  });
}
