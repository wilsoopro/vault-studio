/**
 * server/builds/projects.ts — S3: register and edit build projects from the
 * UI, not only from the "Vault Studio itself" template.
 *
 *  - RegisterProjectSchema is the simple shape the Add project form sends
 *    ({name, repoPath, defaultBranch?, verifyCommand?, engine?}). The runner
 *    turns it into a full BuildProject: the id is a slug of the name, the
 *    base branch is read from git when none is given, and the verify argv is
 *    detected from the repository's own build files when none is given.
 *  - ProjectPatchSchema is what Edit may change. The id never changes (builds
 *    and backlog items point at it).
 *  - Both are STRICT, and every command is an argv array: a shell string is
 *    refused with the shape that works (argv-gate.ts shellStringProblem).
 *
 * The repoPath rules are the runner's (runner.ts validateRepoPath), so a UI
 * registration is judged exactly like the template and the JSON route.
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod/v3";
import { ArgvSchema } from "../../shared/types.js";

const Argv = ArgvSchema.max(64);

export const RegisterProjectSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    repoPath: z.string().trim().min(1).max(4096),
    defaultBranch: z.string().trim().min(1).max(200).optional(),
    verifyCommand: Argv.optional(),
    engine: z.string().min(1).max(64).optional(),
  })
  .strict();
export type RegisterProjectInput = z.infer<typeof RegisterProjectSchema>;

export const ProjectPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    repoPath: z.string().trim().min(1).max(4096).optional(),
    baseBranch: z.string().trim().min(1).max(200).optional(),
    verify: Argv.optional(),
    /** null clears it. */
    setup: Argv.nullable().optional(),
    verifyTimeoutSec: z.number().int().positive().max(7200).optional(),
    allowedPaths: z.array(z.string().min(1)).min(1).optional(),
    envPassthrough: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).optional(),
    /** null clears it (a self-build job then uses the default engine). */
    engine: z.string().min(1).max(64).nullable().optional(),
  })
  .strict();
export type ProjectPatch = z.infer<typeof ProjectPatchSchema>;

/** A project id from its name: lower-case letters, digits and single hyphens (BuildProjectSchema's id rule). */
export function projectSlug(name: string): string {
  const s = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56)
    .replace(/-+$/, "");
  return s || "project";
}

/** `base`, or `base-2`, `base-3`, … when it is taken. */
export function uniqueProjectId(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const id = `${base}-${n}`;
    if (!taken.has(id)) return id;
  }
}

/** A small regular file's text (no symlink followed), or undefined. */
function readSmall(file: string, max = 1024 * 1024): string | undefined {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > max) return undefined;
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/** The placeholder `npm init` writes; it always fails, so it is not a verify command. */
const NPM_PLACEHOLDER = /no test specified/i;

/**
 * The verify argv a repository's own build files suggest, or undefined:
 * package.json with a real "test" script -> npm test; a Makefile with a
 * `test:` target -> make test; Cargo.toml -> cargo test; go.mod -> go test
 * ./... . Read-only, bounded, top level of the repository only.
 */
export function detectVerifyCommand(repo: string): string[] | undefined {
  const pkg = readSmall(path.join(repo, "package.json"));
  if (pkg !== undefined) {
    try {
      const test = (JSON.parse(pkg) as { scripts?: Record<string, unknown> }).scripts?.["test"];
      if (typeof test === "string" && test.trim() && !NPM_PLACEHOLDER.test(test)) return ["npm", "test"];
    } catch {
      /* not JSON: try the next build file */
    }
  }
  for (const name of ["Makefile", "makefile", "GNUmakefile"]) {
    const mk = readSmall(path.join(repo, name));
    if (mk !== undefined && /^test\s*:/m.test(mk)) return ["make", "test"];
  }
  if (readSmall(path.join(repo, "Cargo.toml")) !== undefined) return ["cargo", "test"];
  if (readSmall(path.join(repo, "go.mod")) !== undefined) return ["go", "test", "./..."];
  return undefined;
}
