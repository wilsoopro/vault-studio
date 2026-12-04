/**
 * server/session/store.ts — one append-only JSONL file per session.
 *
 * Each line is either a meta record {t:"meta", meta} or a turn record
 * {t:"turn", turn}. Metadata changes (rename/pin/folder) append a NEW meta line
 * rather than rewriting the file, so the store is crash-safe and the LAST meta
 * line wins on load. Turns replay in order, so a session survives a restart.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { lstatOrUndefined, plannedRealPath, writeFileAtomic } from "../fs-guard.js";
import {
  SessionMetaSchema,
  SessionTurnSchema,
  type ProviderMessage,
  type SessionMeta,
  type SessionRecord,
  type SessionTurn,
} from "../../shared/types.js";

type Line = { t: "meta"; meta: SessionMeta } | { t: "turn"; turn: SessionTurn };
type Snapshot = { raw: Buffer; lines: Line[]; completeBytes: number; torn: boolean };

export function validateSessionId(id: string): void {
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(id) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id)) {
    throw new Error("invalid session id");
  }
}

function decodeSnapshot(raw: Buffer, id: string): Snapshot {
  const lines: Line[] = [];
  let offset = 0;
  while (offset < raw.length) {
    const newline = raw.indexOf(10, offset);
    const end = newline < 0 ? raw.length : newline;
    const text = raw.subarray(offset, end).toString("utf8").trim();
    if (text) {
      let record: unknown;
      try {
        record = JSON.parse(text);
      } catch (err) {
        if (newline < 0 && err instanceof SyntaxError && lines.length > 0) {
          return { raw, lines, completeBytes: offset, torn: true };
        }
        throw err;
      }
      if (!record || typeof record !== "object" || !("t" in record)) throw new Error("invalid session record");
      if (record.t === "meta" && "meta" in record) {
        const meta = SessionMetaSchema.parse(record.meta);
        if (meta.id !== id) throw new Error("session metadata id mismatch");
        lines.push({ t: "meta", meta });
      } else if (record.t === "turn" && "turn" in record) {
        lines.push({ t: "turn", turn: SessionTurnSchema.parse(record.turn) });
      } else throw new Error("invalid session record");
    }
    offset = newline < 0 ? raw.length : newline + 1;
  }
  return { raw, lines, completeBytes: raw.length, torn: false };
}

/** Wave 2 review (MAJOR 1): thrown for an attempt to continue or fork a locked session. */
export class SessionLockedError extends Error {
  constructor(id: string) {
    super(`session ${id} is a locked record (a Morning brief run) and cannot be continued or forked`);
    this.name = "SessionLockedError";
  }
}

/**
 * Round S1 (A1): the run settings a session carries (see SessionMetaSchema).
 * `model: null` CLEARS the stored model (a provider switch whose model list has
 * not loaded yet must not leave the previous provider's model behind).
 */
export type SessionRunSettings = Partial<Pick<SessionMeta, "provider" | "agent">> & { model?: string | null };

/**
 * Round S1 (A2): the conversation history a MODEL may see. A session's turns
 * also hold saved run errors (role "error") so the transcript can show them
 * after a reload; those are UI history only and are dropped here. Every path
 * that hands session turns to a provider must go through this function — the
 * SessionMessage type does not fit ProviderMessage until it has.
 */
export function providerHistory(turns: readonly SessionTurn[]): ProviderMessage[] {
  const out: ProviderMessage[] = [];
  for (const t of turns) {
    const m = t.message;
    if (m.role === "error") continue;
    out.push({ ...m, role: m.role });
  }
  return out;
}

export class SessionStore {
  // Explicit field + assignment rather than a TS parameter property: Node's
  // strip-only type loader (and any strip-only transform in the e2e toolchain)
  // cannot emit the constructor assignment a parameter property implies.
  private sessionsDir: string;
  private realSessionsDir: string;

  constructor(sessionsDir: string) {
    this.sessionsDir = path.resolve(sessionsDir);
    this.realSessionsDir = plannedRealPath(this.sessionsDir);
  }

  private file(id: string): string {
    validateSessionId(id);
    this.checkDirectory();
    const file = path.join(this.sessionsDir, `${id}.jsonl`);
    const st = lstatOrUndefined(file);
    if (st && (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1)) {
      throw new Error("session must be a regular unlinked file");
    }
    return file;
  }

  private checkDirectory(): void {
    if (plannedRealPath(this.sessionsDir) !== this.realSessionsDir) throw new Error("session directory changed");
  }

  private ensureDir(): void {
    this.checkDirectory();
    fs.mkdirSync(this.sessionsDir, { recursive: true });
    this.checkDirectory();
  }

  private appendLine(id: string, line: Line): void {
    const file = this.file(id);
    const existing = lstatOrUndefined(file) ? this.readSnapshot(id) : undefined;
    this.ensureDir();
    const encoded = JSON.stringify(line) + "\n";
    if (existing?.torn) {
      // Keep the original bytes before repairing a crash-interrupted append.
      const archive = `${file}.${crypto.randomUUID()}.corrupt`;
      fs.writeFileSync(archive, existing.raw, { flag: "wx", mode: 0o600 });
      this.file(id);
      const intact = existing.raw.subarray(0, existing.completeBytes);
      writeFileAtomic(this.realSessionsDir, path.basename(file), Buffer.concat([intact, Buffer.from(encoded)]), 0o600);
      return;
    }
    const prefix = existing?.raw.length && existing.raw[existing.raw.length - 1] !== 10 ? "\n" : "";
    const fd = fs.openSync(this.file(id), fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1) throw new Error("session must be a regular unlinked file");
      fs.writeSync(fd, prefix + encoded);
    } finally {
      fs.closeSync(fd);
    }
  }

  /** Create a new session, writing its initial meta line. */
  create(partial: Partial<SessionMeta> = {}): SessionMeta {
    const now = Date.now();
    const meta = SessionMetaSchema.parse({
      id: partial.id ?? crypto.randomUUID(),
      title: partial.title ?? "Untitled session",
      createdAt: partial.createdAt ?? now,
      updatedAt: now,
      pinned: partial.pinned ?? false,
      ...(partial.folder !== undefined ? { folder: partial.folder } : {}),
      ...(partial.agent !== undefined ? { agent: partial.agent } : {}),
      ...(partial.provider !== undefined ? { provider: partial.provider } : {}),
      ...(partial.model !== undefined ? { model: partial.model } : {}),
      ...(partial.locked ? { locked: true } : {}),
    });
    this.appendLine(meta.id, { t: "meta", meta });
    return meta;
  }

  /** Append a conversation message as a turn and bump updatedAt. */
  append(id: string, message: ProviderMessage): SessionTurn {
    const turn = SessionTurnSchema.parse({ ts: Date.now(), message });
    this.appendLine(id, { t: "turn", turn });
    return turn;
  }

  /**
   * Round S1 (A2): save a run error in the session history (role "error") so
   * the transcript still shows it after a reload or a session switch. The
   * caller passes text that is ALREADY redacted (consumeChatRun scrubs it with
   * the app's live secret list); this store writes what it is given.
   */
  appendError(id: string, message: string): SessionTurn {
    const turn = SessionTurnSchema.parse({ ts: Date.now(), message: { role: "error", content: message } });
    this.appendLine(id, { t: "turn", turn });
    return turn;
  }

  private readSnapshot(id: string): Snapshot {
    const file = this.file(id);
    let fd: number;
    try {
      fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`session not found: ${id}`);
      throw err;
    }
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1) throw new Error("session must be a regular unlinked file");
      return decodeSnapshot(fs.readFileSync(fd), id);
    } finally {
      fs.closeSync(fd);
    }
  }

  /** Load a full session: latest meta + all turns in order. */
  load(id: string): SessionRecord {
    const { lines } = this.readSnapshot(id);
    let meta: SessionMeta | undefined;
    const turns: SessionTurn[] = [];
    for (const line of lines) {
      if (line.t === "meta") meta = line.meta;
      else turns.push(line.turn);
    }
    if (!meta) throw new Error(`session has no meta: ${id}`);
    // Reconcile updatedAt with the latest turn so lists sort correctly.
    const lastTurnTs = turns.length > 0 ? turns[turns.length - 1]!.ts : 0;
    meta = { ...meta, updatedAt: Math.max(meta.updatedAt, lastTurnTs) };
    return { meta, turns };
  }

  /** The current meta of a session (latest meta line, reconciled). */
  private meta(id: string): SessionMeta {
    return this.load(id).meta;
  }

  /** List all sessions' metadata, pinned first then newest-updated first. */
  list(): SessionMeta[] {
    this.ensureDir();
    const metas: SessionMeta[] = [];
    for (const name of fs.readdirSync(this.sessionsDir)) {
      if (!name.endsWith(".jsonl")) continue;
      const id = name.slice(0, -".jsonl".length);
      try {
        metas.push(this.meta(id));
      } catch {
        // Skip a corrupt/half-written file rather than failing the whole list.
      }
    }
    metas.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
    return metas;
  }

  private updateMeta(id: string, patch: Partial<SessionMeta>): SessionMeta {
    const current = this.meta(id);
    const next = SessionMetaSchema.parse({ ...current, ...patch, updatedAt: Date.now() });
    this.appendLine(id, { t: "meta", meta: next });
    return next;
  }

  rename(id: string, title: string): SessionMeta {
    return this.updateMeta(id, { title });
  }

  pin(id: string, pinned: boolean): SessionMeta {
    return this.updateMeta(id, { pinned });
  }

  setFolder(id: string, folder: string | undefined): SessionMeta {
    return this.updateMeta(id, { folder });
  }

  /**
   * Round S1 (A1): store the session's provider / model / agent. Only the
   * fields present are changed (a dropdown change sends just its own field);
   * the caller validates them against the configured providers and agents.
   */
  setRunSettings(id: string, settings: SessionRunSettings): SessionMeta {
    const patch: Partial<SessionMeta> = {};
    if (settings.provider !== undefined) patch.provider = settings.provider;
    // null clears: spreading `model: undefined` over the current meta drops it.
    if (settings.model !== undefined) patch.model = settings.model ?? undefined;
    if (settings.agent !== undefined) patch.agent = settings.agent;
    return this.updateMeta(id, patch);
  }

  delete(id: string): void {
    fs.rmSync(this.file(id), { force: true });
  }

  /**
   * Overhaul W3-H (retention.sessionsDays): delete every session whose last
   * activity is older than `days` days before `now`. Last activity is the later
   * of the file's mtime (every turn appends) and the meta `updatedAt` (turns do
   * not bump it). Pinned sessions are kept. `days` <= 0 keeps everything.
   * A corrupt file is skipped, not deleted. Returns the ids removed.
   */
  pruneOlderThan(days: number, now: number = Date.now()): string[] {
    if (!(days > 0)) return [];
    this.ensureDir();
    const cutoff = now - days * 86_400_000;
    const removed: string[] = [];
    for (const name of fs.readdirSync(this.sessionsDir)) {
      if (!name.endsWith(".jsonl")) continue;
      const id = name.slice(0, -".jsonl".length);
      try {
        if (this.readSnapshot(id).torn) continue;
        const meta = this.meta(id);
        if (meta.pinned) continue;
        const last = Math.max(fs.statSync(this.file(id)).mtimeMs, meta.updatedAt);
        if (last >= cutoff) continue;
        this.delete(id);
        removed.push(id);
      } catch {
        // Unreadable or half-written: leave it for the user to look at.
      }
    }
    return removed;
  }

  /**
   * Fork: copy a session's turns into a brand-new session id. A LOCKED
   * session (wave 2 review, MAJOR 1) cannot be forked: the copy would be a
   * continuable conversation built from its record.
   */
  fork(id: string): SessionMeta {
    const src = this.load(id);
    if (src.meta.locked) throw new SessionLockedError(id);
    const forked = this.create({
      title: `${src.meta.title} (fork)`,
      ...(src.meta.folder !== undefined ? { folder: src.meta.folder } : {}),
      ...(src.meta.agent !== undefined ? { agent: src.meta.agent } : {}),
      ...(src.meta.provider !== undefined ? { provider: src.meta.provider } : {}),
      ...(src.meta.model !== undefined ? { model: src.meta.model } : {}),
    });
    for (const turn of src.turns) {
      this.appendLine(forked.id, { t: "turn", turn });
    }
    return forked;
  }
}
