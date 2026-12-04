import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isMiseShim, resolveToolShim } from "./shims.js";
import { runArgv } from "./verify.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) fs.rmSync(tmp.pop()!, { recursive: true, force: true });
});
function dir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "vs-shims-"));
  tmp.push(d);
  return d;
}

/** A fake mise layout: <d>/bin/mise (real) and <d>/mise/shims/node -> mise. */
function fakeMise(d: string): { shims: string; shim: string; mise: string; realNode: string } {
  const mise = path.join(d, "bin", "mise");
  fs.mkdirSync(path.dirname(mise), { recursive: true });
  fs.writeFileSync(mise, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const shims = path.join(d, "mise", "shims");
  fs.mkdirSync(shims, { recursive: true });
  const shim = path.join(shims, "node");
  fs.symlinkSync(mise, shim);
  const realNode = path.join(d, "installs", "node", "bin", "node");
  fs.mkdirSync(path.dirname(realNode), { recursive: true });
  fs.writeFileSync(realNode, "#!/bin/sh\necho real-node\n", { mode: 0o755 });
  return { shims, shim, mise, realNode };
}

describe.skipIf(process.platform === "win32")("resolveToolShim", () => {
  it("recognises a mise shim by its symlink target and by a /mise/shims/ path", () => {
    const d = dir();
    const m = fakeMise(d);
    expect(isMiseShim(m.shim)).toBe(true);
    expect(isMiseShim("/x/mise/shims/npm")).toBe(true);
    expect(isMiseShim(m.realNode)).toBe(false);
  });

  it("replaces the shim with the file mise names, asked with the REAL environment", async () => {
    const d = dir();
    const m = fakeMise(d);
    const realEnv = { HOME: "/real/home", PATH: m.shims };
    let asked: unknown[] = [];
    const r = await resolveToolShim(["node", "test.js"], {
      runEnv: { PATH: m.shims, HOME: path.join(d, "empty-home") },
      realEnv,
      miseWhich: (shim, tool, env) => {
        asked = [shim, tool, env.HOME];
        return m.realNode + "\n";
      },
    });
    expect(r.argv).toEqual([m.realNode, "test.js"]);
    expect(asked).toEqual([m.shim, "node", "/real/home"]);
    expect(r.note).toMatch(/resolved through mise/);
  });

  it("leaves a real binary, an absolute path and an unknown name alone", async () => {
    const d = dir();
    const m = fakeMise(d);
    const realDir = path.dirname(m.realNode);
    expect(await resolveToolShim(["node", "x"], { runEnv: { PATH: realDir }, miseWhich: () => { throw new Error("must not be called"); } })).toEqual({ argv: ["node", "x"] });
    expect(await resolveToolShim([m.realNode, "x"], { runEnv: { PATH: m.shims } })).toEqual({ argv: [m.realNode, "x"] });
    expect(await resolveToolShim(["no-such-tool-xyz"], { runEnv: { PATH: m.shims } })).toEqual({ argv: ["no-such-tool-xyz"] });
  });

  it("when mise cannot answer, runs the command as written and says why", async () => {
    const d = dir();
    const m = fakeMise(d);
    const a = await resolveToolShim(["node"], { runEnv: { PATH: m.shims }, miseWhich: () => { throw new Error("mise exploded"); } });
    expect(a.argv).toEqual(["node"]);
    expect(a.note).toMatch(/mise which failed \(mise exploded\)/);
    const b = await resolveToolShim(["node"], { runEnv: { PATH: m.shims }, miseWhich: async () => "" });
    expect(b.argv).toEqual(["node"]);
    expect(b.note).toMatch(/did not name a real file/);
  });

  it("runArgv launches the resolved file and reports the note", async () => {
    const d = dir();
    const m = fakeMise(d);
    const notes: string[] = [];
    const r = await runArgv({
      argv: ["node", "anything"],
      cwd: d,
      timeoutMs: 5000,
      baseEnv: { PATH: m.shims, HOME: "/real/home" },
      envOverlay: { HOME: path.join(d, "private-home") },
      onNote: (n) => notes.push(n),
      miseWhich: () => m.realNode,
    });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("real-node");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain(m.realNode);
  });
});
