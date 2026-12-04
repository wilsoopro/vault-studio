/**
 * server/approval/audit.ts — append every auto-approved tool call to a JSONL
 * audit log. The approval engine treats this as fail-closed: if the audit line
 * cannot be written, the auto-approval is NOT granted (see engine.ts).
 */
import fs from "node:fs";
import path from "node:path";

export interface AuditEntry {
  ts: number;
  tool: string;
  args: Record<string, unknown>;
  mode: string;
  reason: string;
}

/** Signature of the audit appender (injectable so tests can force failures). */
export type AuditFn = (entry: AuditEntry) => void;

/** Append one JSONL line to the audit log, creating the dir if needed. */
export function appendAudit(auditLogPath: string, entry: AuditEntry): void {
  fs.mkdirSync(path.dirname(auditLogPath), { recursive: true });
  fs.appendFileSync(auditLogPath, JSON.stringify(entry) + "\n", "utf8");
}

/** Read audit entries back (used by tests and the audit viewer). */
export function readAudit(auditLogPath: string): AuditEntry[] {
  let raw: string;
  try {
    raw = fs.readFileSync(auditLogPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  return raw
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as AuditEntry);
}
