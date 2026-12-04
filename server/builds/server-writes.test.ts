/**
 * server/builds/server-writes.test.ts — review round 3: a server write is
 * recorded as the bytes the SERVER wrote, not whatever is on disk afterwards.
 *
 * If the "after" fingerprint were re-read from disk, a build writing the same
 * file between the server's rename and that re-read would have its content
 * recorded as the server's, and the tamper guard would accept it.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fingerprintPath } from "./fingerprint.js";
import { serverChain, serverWrite, serverWriteSeq } from "./server-writes.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-swrite-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("serverWrite records what the server wrote", () => {
  it("a write that lands between the server's rename and the record is NOT counted as the server's", () => {
    const p = path.join(dir, "lessons.json");
    fs.writeFileSync(p, "v1");
    const seq = serverWriteSeq();
    const was = fingerprintPath(p);
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, "v2");
    serverWrite(
      p,
      () => {
        fs.renameSync(tmp, p);
        // Simulates a build writing the file right after the server's rename.
        fs.appendFileSync(p, " planted");
      },
      { fromFile: tmp },
    );
    const chain = serverChain(p, was, seq);
    expect(chain.advanced).toBe(true);
    expect(chain.end).not.toBe(fingerprintPath(p));
    expect(chain.bytes?.toString()).toBe("v2");
  });

  it("a clean server write chains to the file on disk", () => {
    const p = path.join(dir, "skills-manifest.json");
    const seq = serverWriteSeq();
    const was = fingerprintPath(p);
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, '{"skills":[]}');
    serverWrite(p, () => fs.renameSync(tmp, p), { fromFile: tmp });
    expect(serverChain(p, was, seq).end).toBe(fingerprintPath(p));
  });

  it("a server delete is recorded as absent", () => {
    const p = path.join(dir, "x.md");
    fs.writeFileSync(p, "x");
    const seq = serverWriteSeq();
    const was = fingerprintPath(p);
    serverWrite(p, () => fs.rmSync(p), { absent: true });
    expect(serverChain(p, was, seq).end).toBe("absent");
  });
});
