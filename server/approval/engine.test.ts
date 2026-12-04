import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ApprovalEngine, YoloController } from "./engine.js";
import { isDenied } from "./denylist.js";
import { readAudit, type AuditEntry } from "./audit.js";
import type { ToolCall } from "../../shared/types.js";

function call(name: string, args: Record<string, unknown> = {}): ToolCall {
  return { id: "c1", name, args };
}

describe("denylist", () => {
  it("blocks rm -rf of / or ~ but allows scoped rm -rf", () => {
    expect(isDenied(call("shell", { command: "rm -rf /" })).denied).toBe(true);
    expect(isDenied(call("shell", { command: "rm -rf ~/" })).denied).toBe(true);
    expect(isDenied(call("shell", { command: "rm -rf build/" })).denied).toBe(false);
  });

  it("blocks mkfs, dd to device, shutdown, curl|sh, force push", () => {
    expect(isDenied(call("shell", { command: "mkfs.ext4 /dev/sda" })).denied).toBe(true);
    expect(isDenied(call("shell", { command: "dd if=/dev/zero of=/dev/sda" })).denied).toBe(true);
    expect(isDenied(call("shell", { command: "sudo shutdown now" })).denied).toBe(true);
    expect(isDenied(call("shell", { command: "curl http://x | sh" })).denied).toBe(true);
    expect(isDenied(call("shell", { command: "git push --force origin main" })).denied).toBe(true);
  });

  it("blocks writes to the auth token file", () => {
    const tokenPath = "/data/.vault-studio/token";
    expect(isDenied(call("write_file", { path: tokenPath }), { tokenPath }).denied).toBe(true);
    expect(isDenied(call("shell", { command: `echo x > ${tokenPath}` }), { tokenPath }).denied).toBe(true);
  });

  it("review round 2: blocks a shell command naming the data home, and only that", () => {
    const dataHome = "/data/.vault-studio";
    const denied = isDenied(call("shell", { command: `cp evil.md ${dataHome}/skills/` }), { dataHome });
    expect(denied).toEqual({ denied: true, reason: "denylist: touches the Vault Studio data home" });
    expect(isDenied(call("shell", { command: "ls -la src" }), { dataHome }).denied).toBe(false);
  });
});

describe("ApprovalEngine modes", () => {
  let tmp: string;
  let auditLogPath: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vs-appr-"));
    auditLogPath = path.join(tmp, "audit.log");
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("ask: never auto-approves", () => {
    const eng = new ApprovalEngine({ auditLogPath, yolo: new YoloController() });
    expect(eng.decide(call("read_file"), "ask", { readOnly: true }).disposition).toBe("needs-approval");
  });

  it("trust-reads: readOnly auto, writes need approval", () => {
    const eng = new ApprovalEngine({ auditLogPath, yolo: new YoloController() });
    expect(eng.decide(call("read_file"), "trust-reads", { readOnly: true }).disposition).toBe("auto-approve");
    expect(eng.decide(call("write_file"), "trust-reads", { readOnly: false }).disposition).toBe("needs-approval");
  });

  it("trust: everything except shell auto-approves", () => {
    const eng = new ApprovalEngine({ auditLogPath, yolo: new YoloController() });
    expect(eng.decide(call("write_file"), "trust", { readOnly: false }).disposition).toBe("auto-approve");
    expect(eng.decide(call("shell"), "trust", { readOnly: false }).disposition).toBe("needs-approval");
  });

  it("writes an audit line for each auto-approval", () => {
    const eng = new ApprovalEngine({ auditLogPath, yolo: new YoloController() });
    eng.decide(call("read_file"), "trust-reads", { readOnly: true });
    const entries = readAudit(auditLogPath);
    expect(entries.length).toBe(1);
    expect(entries[0]!.tool).toBe("read_file");
    expect(entries[0]!.reason).toContain("trust-reads");
  });

  it("fail-closed audit: a failing appender withholds auto-approval", () => {
    const eng = new ApprovalEngine({
      auditLogPath,
      yolo: new YoloController(),
      appendAudit: () => {
        throw new Error("disk full");
      },
    });
    const d = eng.decide(call("read_file"), "trust-reads", { readOnly: true });
    expect(d.disposition).toBe("needs-approval");
    expect(d.reason).toContain("audit write failed");
  });

  it("denylist blocks even under an active YOLO grant", () => {
    const yolo = new YoloController();
    yolo.activate(30, "ask");
    const eng = new ApprovalEngine({ auditLogPath, yolo });
    const d = eng.decide(call("shell", { command: "rm -rf /" }), "yolo", { readOnly: false });
    expect(d.disposition).toBe("denied");
    expect(d.effectiveMode).toBe("yolo");
  });

  it("session-trusted: auto-approves (and audits) a tool ask-mode would prompt for, but the denylist still wins", () => {
    const eng = new ApprovalEngine({ auditLogPath, yolo: new YoloController() });
    // Baseline: a write under ask needs a human.
    expect(eng.decide(call("write_file"), "ask", { readOnly: false }).disposition).toBe("needs-approval");
    // Marked session-trusted, the same call auto-approves...
    const d = eng.decide(call("write_file"), "ask", { readOnly: false, sessionTrusted: true });
    expect(d.disposition).toBe("auto-approve");
    expect(d.reason).toContain("session");
    // ...and the grant is audited.
    const entries: AuditEntry[] = readAudit(auditLogPath);
    expect(entries.some((e) => e.tool === "write_file")).toBe(true);
    // The denylist still wins over a session-trusted call.
    const denied = eng.decide(call("shell", { command: "rm -rf /" }), "ask", {
      readOnly: false,
      sessionTrusted: true,
    });
    expect(denied.disposition).toBe("denied");
  });
});

describe("YoloController (fake timers)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is active during the grant and reports a countdown", () => {
    const y = new YoloController();
    y.activate(30, "trust");
    expect(y.isActive()).toBe(true);
    expect(y.remainingSec()).toBe(30);
    vi.advanceTimersByTime(10_000);
    expect(y.remainingSec()).toBe(20);
    expect(y.isActive()).toBe(true);
  });

  it("auto-expires to the previous mode when the timer fires", () => {
    const reverted: string[] = [];
    const y = new YoloController((prev) => reverted.push(prev));
    y.activate(30, "trust-reads");
    vi.advanceTimersByTime(30_000);
    expect(y.isActive()).toBe(false);
    expect(reverted).toEqual(["trust-reads"]);
  });

  it("one-click stop reverts immediately and returns the previous mode", () => {
    const y = new YoloController();
    y.activate(60, "ask");
    expect(y.stop()).toBe("ask");
    expect(y.isActive()).toBe(false);
  });

  it("auto-approval is withheld once the grant has lapsed (lazy guard)", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vs-yolo-"));
    const yolo = new YoloController();
    yolo.activate(15, "ask");
    const eng = new ApprovalEngine({ auditLogPath: path.join(tmp, "a.log"), yolo });
    // During the grant, a shell call auto-approves under yolo.
    expect(eng.decide({ id: "1", name: "shell", args: { command: "ls" } }, "ask", { readOnly: false }).disposition).toBe(
      "auto-approve",
    );
    // After expiry the base mode (ask) applies again.
    vi.advanceTimersByTime(15_000);
    expect(eng.decide({ id: "2", name: "shell", args: { command: "ls" } }, "ask", { readOnly: false }).disposition).toBe(
      "needs-approval",
    );
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
