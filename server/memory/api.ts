/**
 * server/memory/api.ts — the Memory view's routes (wave 5, #14), on the
 * token-gated /api router:
 *
 *   GET    /memory?q=&kind=&pinned=1&limit=&offset=   search / list, pinned first
 *   POST   /memory          {text, kind?, tags?, pinned?}   -> 201 {item}
 *   PATCH  /memory/:id      {text?, kind?, tags?, pinned?}  -> 200 {item} | 404
 *   DELETE /memory/:id                                      -> 200 | 404
 *
 * All limits, the redaction and the parameterized search live in the store
 * (store.ts); this file only validates shapes and maps errors to statuses.
 * Logging: ids and counts only, never memory text or a query.
 */
import type { Response, Router } from "express";
import { z } from "zod/v3";
import { MEMORY_KINDS } from "../../shared/types.js";
import { MEMORY_LIMITS, MemoryFullError, MemoryInputError, MemoryUnavailableError, type MemoryStore } from "./store.js";

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const KindSchema = z.enum(MEMORY_KINDS);
const TagsSchema = z.array(z.string()).max(MEMORY_LIMITS.maxTags);
const CreateSchema = z.object({ text: z.string(), kind: KindSchema.optional(), tags: TagsSchema.optional(), pinned: z.boolean().optional() }).strict();
const PatchSchema = z.object({ text: z.string().optional(), kind: KindSchema.optional(), tags: TagsSchema.optional(), pinned: z.boolean().optional() }).strict();
const ListSchema = z.object({
  q: z.string().max(MEMORY_LIMITS.maxQuery, `the search must be at most ${MEMORY_LIMITS.maxQuery} characters`).optional(),
  kind: KindSchema.optional(),
  pinned: z.enum(["0", "1"]).optional(),
  limit: z.coerce.number().int().min(1).max(MEMORY_LIMITS.maxPage).optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).optional(),
});

/** One query value as a string (Express may hand back arrays for repeated keys: refused). */
function one(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function sendError(res: Response, err: unknown, log: (m: string) => void): void {
  if (err instanceof MemoryInputError || err instanceof MemoryFullError || err instanceof MemoryUnavailableError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  // Review m2: never the message — a SQLite error can quote the query.
  log(`[memory] request failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`);
  res.status(500).json({ error: "the memory store failed" });
}

export function registerMemoryRoutes(api: Router, deps: { store: MemoryStore; log?: (m: string) => void }): void {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const { store } = deps;

  api.get("/memory", (req, res) => {
    for (const k of ["q", "kind", "pinned", "limit", "offset"]) {
      if (req.query[k] !== undefined && typeof req.query[k] !== "string") return void res.status(400).json({ error: `${k} must be given once` });
    }
    const p = ListSchema.safeParse({ q: one(req.query["q"]), kind: one(req.query["kind"]), pinned: one(req.query["pinned"]), limit: one(req.query["limit"]), offset: one(req.query["offset"]) });
    if (!p.success) return void res.status(400).json({ error: p.error.issues[0]?.message ?? "bad query" });
    try {
      const r = store.list({
        ...(p.data.q !== undefined ? { q: p.data.q } : {}),
        ...(p.data.kind ? { kind: p.data.kind } : {}),
        ...(p.data.pinned !== undefined ? { pinned: p.data.pinned === "1" } : {}),
        ...(p.data.limit !== undefined ? { limit: p.data.limit } : {}),
        ...(p.data.offset !== undefined ? { offset: p.data.offset } : {}),
      });
      res.json({ ...r, backend: store.backend, limits: { maxText: MEMORY_LIMITS.maxText, maxQuery: MEMORY_LIMITS.maxQuery, maxTags: MEMORY_LIMITS.maxTags } });
    } catch (err) {
      sendError(res, err, log);
    }
  });

  api.post("/memory", (req, res) => {
    const p = CreateSchema.safeParse(req.body ?? {});
    if (!p.success) return void res.status(400).json({ error: p.error.issues[0]?.message ?? "invalid body" });
    try {
      const item = store.add({ text: p.data.text, source: "user", ...(p.data.kind ? { kind: p.data.kind } : {}), ...(p.data.tags ? { tags: p.data.tags } : {}), ...(p.data.pinned ? { pinned: true } : {}) });
      log(`[memory] added ${item.id} (${item.kind})`);
      res.status(201).json({ item });
    } catch (err) {
      sendError(res, err, log);
    }
  });

  api.patch("/memory/:id", (req, res) => {
    const id = req.params.id;
    if (!ID_RE.test(id)) return void res.status(404).json({ error: "no such memory" });
    const p = PatchSchema.safeParse(req.body ?? {});
    if (!p.success) return void res.status(400).json({ error: p.error.issues[0]?.message ?? "invalid body" });
    try {
      const item = store.update(id, {
        ...(p.data.text !== undefined ? { text: p.data.text } : {}),
        ...(p.data.kind ? { kind: p.data.kind } : {}),
        ...(p.data.tags ? { tags: p.data.tags } : {}),
        ...(p.data.pinned !== undefined ? { pinned: p.data.pinned } : {}),
      });
      if (!item) return void res.status(404).json({ error: "no such memory" });
      res.json({ item });
    } catch (err) {
      sendError(res, err, log);
    }
  });

  api.delete("/memory/:id", (req, res) => {
    const id = req.params.id;
    if (!ID_RE.test(id)) return void res.status(404).json({ error: "no such memory" });
    try {
      if (!store.remove(id)) return void res.status(404).json({ error: "no such memory" });
      log(`[memory] deleted ${id}`);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err, log);
    }
  });
}
