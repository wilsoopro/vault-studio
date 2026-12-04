/**
 * server/lessons/api.test.ts — the lessons HTTP surface over the built app:
 * CRUD, confirm/contradict, the injectable list, auth, and on-disk redaction.
 *
 * Probe secrets are assembled from parts so this source carries no forbidden
 * literal (the repo-wide leak-scan reads test files too).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema, LESSON_TRIGGER_MAX_LEN, LESSON_ACTION_MAX_LEN, type Lesson } from "../../shared/types.js";

const AWS_KEY = "AKIA" + "ABCDEFGHIJKLMNOP";

let home: string;
let server: Server;
let base: string;
let token: string;
let paths: ReturnType<typeof studioPaths>;

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-lessons-home-"));
  paths = studioPaths(home);
  const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock" });
  const ctx = createApp({ config, paths, kiroAgentsDir: null });
  token = ctx.token;
  server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(home, { recursive: true, force: true });
});

const H = () => ({ "x-vault-token": token, "content-type": "application/json" });

async function api<T>(method: string, p: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: H(),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}

const lessonBody = (over: Record<string, unknown> = {}) => ({
  trigger: "writing a commit message",
  action: "keep the subject under 72 chars",
  ...over,
});

describe("lessons API", () => {
  it("requires auth on every route", async () => {
    const res = await fetch(`${base}/api/lessons`, { method: "GET" });
    expect(res.status).toBe(401);
  });

  it("creates, lists, edits and deletes a lesson", async () => {
    const empty = await api<{ lessons: Lesson[] }>("GET", "/api/lessons");
    expect(empty.body.lessons).toEqual([]);

    const created = await api<{ lesson: Lesson }>("POST", "/api/lessons", lessonBody());
    expect(created.status).toBe(200);
    expect(created.body.lesson.status).toBe("active");
    expect(created.body.lesson.confidence).toBeGreaterThanOrEqual(0.3);
    const id = created.body.lesson.id;

    const edited = await api<{ lesson: Lesson }>("PUT", `/api/lessons/${id}`, { action: "keep it under 50 chars" });
    expect(edited.body.lesson.action).toBe("keep it under 50 chars");

    const del = await api<{ ok: boolean }>("DELETE", `/api/lessons/${id}`);
    expect(del.body.ok).toBe(true);
    const after = await api<{ lessons: Lesson[] }>("GET", "/api/lessons");
    expect(after.body.lessons.map((l) => l.id)).not.toContain(id);
  });

  it("rejects an invalid create and 404s an unknown id", async () => {
    const bad = await api<{ error: string }>("POST", "/api/lessons", { trigger: "", action: "" });
    expect(bad.status).toBe(400);
    const miss = await api("POST", "/api/lessons/nope/confirm");
    expect(miss.status).toBe(404);
  });

  it("confirm raises confidence; contradict lowers it", async () => {
    const created = await api<{ lesson: Lesson }>("POST", "/api/lessons", lessonBody({ confidence: 0.5 }));
    const id = created.body.lesson.id;
    const up = await api<{ lesson: Lesson }>("POST", `/api/lessons/${id}/confirm`);
    expect(up.body.lesson.confidence).toBeGreaterThan(0.5);
    const down = await api<{ lesson: Lesson }>("POST", `/api/lessons/${id}/contradict`);
    expect(down.body.lesson.confidence).toBeLessThan(up.body.lesson.confidence);
  });

  it("AT: a correction drops a lesson below threshold so it stops being injectable", async () => {
    const created = await api<{ lesson: Lesson }>("POST", "/api/lessons", lessonBody({ confidence: 0.5 }));
    const id = created.body.lesson.id;
    const inj1 = await api<{ lessons: Lesson[] }>("GET", "/api/lessons/injectable");
    expect(inj1.body.lessons.map((l) => l.id)).toContain(id);

    await api("POST", `/api/lessons/${id}/contradict`); // 0.5 -> 0.3 (still active)
    await api("POST", `/api/lessons/${id}/contradict`); // 0.3 -> 0.1 (dormant)

    const inj2 = await api<{ lessons: Lesson[] }>("GET", "/api/lessons/injectable");
    expect(inj2.body.lessons.map((l) => l.id)).not.toContain(id);
    const all = await api<{ lessons: Lesson[] }>("GET", "/api/lessons");
    expect(all.body.lessons.find((l) => l.id === id)?.status).toBe("dormant");
  });

  it("redacts secrets in lesson text before anything reaches disk", async () => {
    await api("POST", "/api/lessons", lessonBody({ action: `never paste ${AWS_KEY} into a prompt` }));
    const raw = fs.readFileSync(paths.lessonsJson, "utf8");
    expect(raw).not.toContain(AWS_KEY);
  });
});

/** Interface of a lesson's derived health, as served by GET /api/lessons/health. */
interface Health {
  lessonId: string;
  appliedCount: number;
  helped: number;
  hurt: number;
  lastAppliedAt?: number;
  stale: boolean;
  healthScore: number;
  needsReview: boolean;
}

describe("lessons health API (item 6)", () => {
  it("requires auth", async () => {
    const res = await fetch(`${base}/api/lessons/health`, { method: "GET" });
    expect(res.status).toBe(401);
  });

  it("AT: a lesson applied then corrected reads health down and is flagged for review", async () => {
    const created = await api<{ lesson: Lesson }>("POST", "/api/lessons", lessonBody({ confidence: 0.5 }));
    const id = created.body.lesson.id;
    const appliedAt = Date.now() - 60_000;

    // Seed the application log + a later same-session correction observation,
    // the two signals the health route correlates (the chat loop writes these
    // live; here we pre-seed the on-disk files the stores read).
    fs.appendFileSync(
      paths.lessonApplicationsJson,
      JSON.stringify({ id: "a1", lessonId: id, session: "s1", ts: appliedAt, turn: 1 }) + "\n",
    );
    fs.appendFileSync(
      paths.observationsJson,
      JSON.stringify({
        id: "o1",
        ts: appliedAt + 1000,
        session: "s1",
        kind: "correction",
        tool: "(correction)",
        outcome: "ok",
        args: "",
        result: "",
        correction: true,
        turn: 2,
        correctedTurn: 1,
        correctedTools: ["fs_write"],
        correctedLessonIds: [id],
      }) + "\n",
    );

    const res = await api<{ health: Health[] }>("GET", "/api/lessons/health");
    expect(res.status).toBe(200);
    const h = res.body.health.find((x) => x.lessonId === id)!;
    expect(h.hurt).toBe(1);
    expect(h.helped).toBe(0);
    expect(h.needsReview).toBe(true);
  });

  it("a lesson applied without a following correction is not flagged for review", async () => {
    const created = await api<{ lesson: Lesson }>("POST", "/api/lessons", lessonBody({ confidence: 0.8 }));
    const id = created.body.lesson.id;
    const appliedAt = Date.now() - 60_000;
    fs.appendFileSync(
      paths.lessonApplicationsJson,
      JSON.stringify({ id: "a2", lessonId: id, session: "s9", ts: appliedAt }) + "\n",
    );
    fs.appendFileSync(
      paths.observationsJson,
      JSON.stringify({
        id: "o2",
        ts: appliedAt + 1000,
        session: "s9",
        tool: "fs_read",
        outcome: "ok",
        args: "",
        result: "",
        correction: false,
      }) + "\n",
    );

    const res = await api<{ health: Health[] }>("GET", "/api/lessons/health");
    const h = res.body.health.find((x) => x.lessonId === id)!;
    expect(h.helped).toBe(1);
    expect(h.hurt).toBe(0);
    expect(h.needsReview).toBe(false);
  });
});

/** The shape GET /api/lessons/export returns. */
interface Export {
  schema: string;
  version: number;
  exportedAt: number;
  lessons: { trigger: string; action: string; confidence: number; source: string }[];
}
/** The shape POST /api/lessons/import returns. */
interface ImportResult {
  imported: number;
  skipped: number;
  lessons: Lesson[];
}

const ACCOUNT = "4444" + "55556666"; // 12 digits once joined

describe("lessons export / import API (item 7)", () => {
  it("requires auth on export and import", async () => {
    const exp = await fetch(`${base}/api/lessons/export`, { method: "GET" });
    expect(exp.status).toBe(401);
    const imp = await fetch(`${base}/api/lessons/import`, { method: "POST" });
    expect(imp.status).toBe(401);
  });

  it("AT: an export→import round-trip de-dups (nothing re-created)", async () => {
    await api("POST", "/api/lessons", lessonBody({ trigger: "aaa", action: "do X" }));
    await api("POST", "/api/lessons", lessonBody({ trigger: "bbb", action: "do Y" }));

    const exp = await api<Export>("GET", "/api/lessons/export");
    expect(exp.status).toBe(200);
    expect(exp.body.schema).toBe("vault-studio/lessons");
    expect(exp.body.lessons).toHaveLength(2);

    const imp = await api<ImportResult>("POST", "/api/lessons/import", exp.body);
    expect(imp.status).toBe(200);
    expect(imp.body.imported).toBe(0);
    expect(imp.body.skipped).toBe(2);

    const all = await api<{ lessons: Lesson[] }>("GET", "/api/lessons");
    expect(all.body.lessons).toHaveLength(2); // no duplicates landed
  });

  it("AT: export never includes secrets even if a lesson text had one", async () => {
    // Seed lessons.json on disk with a raw secret in `action`, bypassing the
    // create() redactor, so only export's own redaction can scrub it.
    const now = Date.now();
    fs.writeFileSync(
      paths.lessonsJson,
      JSON.stringify({
        version: 1,
        lessons: [
          {
            id: "leaky",
            trigger: `deploy to ${ACCOUNT}`,
            action: `never paste ${AWS_KEY} into a prompt`,
            negative: false,
            scope: "project",
            confidence: 0.6,
            evidenceCount: 0,
            appliedCount: 0,
            source: "manual",
            status: "active",
            createdAt: now,
            updatedAt: now,
          },
        ],
      }),
      "utf8",
    );

    const exp = await api<Export>("GET", "/api/lessons/export");
    expect(exp.status).toBe(200);
    const serialized = JSON.stringify(exp.body);
    expect(serialized).not.toContain(AWS_KEY);
    expect(serialized).not.toContain(ACCOUNT);
  });

  it("imports a fresh file at lowered confidence with source 'import'", async () => {
    const imp = await api<ImportResult>("POST", "/api/lessons/import", {
      schema: "vault-studio/lessons",
      version: 1,
      exportedAt: Date.now(),
      lessons: [{ trigger: "shared tip", action: "run the gate before pushing", confidence: 0.9, source: "manual" }],
    });
    expect(imp.status).toBe(200);
    expect(imp.body.imported).toBe(1);
    const all = await api<{ lessons: Lesson[] }>("GET", "/api/lessons");
    const landed = all.body.lessons.find((l) => l.trigger === "shared tip")!;
    expect(landed.source).toBe("import");
    expect(landed.confidence).toBeLessThanOrEqual(0.5);
  });

  it("AT: a malformed import is rejected with 400", async () => {
    const bad = await api<{ error: string }>("POST", "/api/lessons/import", { not: "an export" });
    expect(bad.status).toBe(400);
    const badVersion = await api<{ error: string }>("POST", "/api/lessons/import", {
      schema: "vault-studio/lessons",
      version: 999,
      exportedAt: Date.now(),
      lessons: [],
    });
    expect(badVersion.status).toBe(400);
  });

  it("AT: an oversized import (too many lessons) is rejected with 400", async () => {
    const lessons = Array.from({ length: 1001 }, (_, i) => ({ trigger: `t${i}`, action: `a${i}` }));
    const big = await api<{ error: string }>("POST", "/api/lessons/import", {
      schema: "vault-studio/lessons",
      version: 1,
      exportedAt: Date.now(),
      lessons,
    });
    expect(big.status).toBe(400);
    expect(big.body.error).toMatch(/too many/i);
  });
});

describe("lessons import review API (VS-M3)", () => {
  const doc = (lessons: Record<string, unknown>[]) => ({
    schema: "vault-studio/lessons",
    version: 1,
    exportedAt: Date.now(),
    lessons,
  });
  const injectableIds = async () =>
    (await api<{ lessons: Lesson[] }>("GET", "/api/lessons/injectable")).body.lessons.map((l) => l.id);

  it("AT: POST /api/lessons/import?dryRun=1 returns a preview and leaves lessons.json byte-identical", async () => {
    await api("POST", "/api/lessons", lessonBody({ trigger: "dup", action: "same" }));
    const before = fs.readFileSync(paths.lessonsJson);
    const preview = await api<ImportResult & { dryRun: boolean }>(
      "POST",
      "/api/lessons/import?dryRun=1",
      doc([
        { trigger: "dup", action: "same" },
        { trigger: "fresh tip", action: "do the new thing" },
      ]),
    );
    expect(preview.status).toBe(200);
    expect(preview.body.dryRun).toBe(true);
    expect(preview.body.imported).toBe(1);
    expect(preview.body.skipped).toBe(1);
    expect(preview.body.lessons.map((l) => l.trigger)).toEqual(["fresh tip"]);
    expect(fs.readFileSync(paths.lessonsJson).equals(before)).toBe(true);
    const all = await api<{ lessons: Lesson[] }>("GET", "/api/lessons");
    expect(all.body.lessons).toHaveLength(1);
  });

  it("a dry run still validates: a malformed file is a 400 and writes nothing", async () => {
    const bad = await api<{ error: string }>("POST", "/api/lessons/import?dryRun=1", { not: "an export" });
    expect(bad.status).toBe(400);
    expect(fs.existsSync(paths.lessonsJson)).toBe(false);
  });

  it("AT: a fresh import is absent from /api/lessons/injectable until activated", async () => {
    const imp = await api<ImportResult>("POST", "/api/lessons/import", doc([{ trigger: "shared tip", action: "run the gate" }]));
    expect(imp.status).toBe(200);
    const id = imp.body.lessons[0]!.id;
    expect(imp.body.lessons[0]!.status).toBe("pending");
    expect(await injectableIds()).not.toContain(id);

    const act = await api<{ lesson: Lesson }>("POST", `/api/lessons/${id}/activate`);
    expect(act.status).toBe(200);
    expect(act.body.lesson.status).toBe("active");
    expect(await injectableIds()).toContain(id);

    const miss = await api("POST", "/api/lessons/nope/activate");
    expect(miss.status).toBe(404);
  });

  it("POST /api/lessons/activate-pending activates every pending import", async () => {
    await api("POST", "/api/lessons/import", doc([{ trigger: "t1", action: "a1" }, { trigger: "t2", action: "a2" }]));
    expect(await injectableIds()).toHaveLength(0);
    const all = await api<{ lessons: Lesson[] }>("POST", "/api/lessons/activate-pending");
    expect(all.status).toBe(200);
    expect(all.body.lessons).toHaveLength(2);
    expect(await injectableIds()).toHaveLength(2);
  });

  it("rejects an over-long trigger or action on create, edit and import with 400", async () => {
    const longT = "t".repeat(LESSON_TRIGGER_MAX_LEN + 1);
    const longA = "a".repeat(LESSON_ACTION_MAX_LEN + 1);
    expect((await api("POST", "/api/lessons", lessonBody({ trigger: longT }))).status).toBe(400);
    expect((await api("POST", "/api/lessons", lessonBody({ action: longA }))).status).toBe(400);
    const created = await api<{ lesson: Lesson }>("POST", "/api/lessons", lessonBody());
    expect((await api("PUT", `/api/lessons/${created.body.lesson.id}`, { action: longA })).status).toBe(400);
    const imp = await api<{ error: string }>("POST", "/api/lessons/import", doc([{ trigger: "ok", action: longA }]));
    expect(imp.status).toBe(400);
    expect(imp.body.error).toMatch(/too long/i);
  });
});
