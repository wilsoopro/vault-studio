/**
 * web/src/lib/clipboard.test.ts — copyText uses the async Clipboard API when
 * the page has it, and falls back to a hidden textarea + execCommand("copy")
 * where it does not (plain-HTTP pages that are not localhost, e.g. a phone on
 * the LAN). Fakes stand in for navigator/document so this runs in node.
 */
import { describe, expect, it } from "vitest";
import { copyText, type ClipboardEnv } from "./clipboard";

interface FakeTextarea {
  value: string;
  style: Record<string, string>;
  attrs: Record<string, string>;
  selected: boolean;
  setAttribute(n: string, v: string): void;
  select(): void;
  setSelectionRange(a: number, b: number): void;
}

function fakeDoc(opts: { execResult?: boolean; execThrows?: boolean } = {}) {
  const log: string[] = [];
  let copied: string | undefined;
  let attached: FakeTextarea | undefined;
  let active: unknown = { focus: () => log.push("refocus") };
  const doc = {
    get activeElement() {
      return active;
    },
    body: {
      appendChild(el: FakeTextarea) {
        attached = el;
        log.push("append");
      },
      removeChild(el: FakeTextarea) {
        if (el === attached) attached = undefined;
        log.push("remove");
      },
    },
    createElement(tag: string): FakeTextarea {
      log.push(`create:${tag}`);
      const el: FakeTextarea = {
        value: "",
        style: {},
        attrs: {},
        selected: false,
        setAttribute(n, v) {
          el.attrs[n] = v;
        },
        select() {
          el.selected = true;
          active = el;
        },
        setSelectionRange() {},
      };
      return el;
    },
    execCommand(cmd: string) {
      log.push(`exec:${cmd}`);
      if (opts.execThrows) throw new Error("not allowed");
      if (attached?.selected) copied = attached.value;
      return opts.execResult ?? true;
    },
  };
  return { doc, log, get copied() { return copied; }, get attached() { return attached; } };
}

describe("copyText", () => {
  it("uses navigator.clipboard.writeText when available", async () => {
    const writes: string[] = [];
    const d = fakeDoc();
    const env: ClipboardEnv = { clipboard: { writeText: async (t) => void writes.push(t) }, document: d.doc };
    expect(await copyText("const a = 1;", env)).toBe(true);
    expect(writes).toEqual(["const a = 1;"]);
    expect(d.log).not.toContain("exec:copy"); // no fallback needed
  });

  it("falls back to execCommand('copy') when navigator.clipboard is missing", async () => {
    const d = fakeDoc();
    expect(await copyText("line 1\nline 2", { clipboard: undefined, document: d.doc })).toBe(true);
    expect(d.copied).toBe("line 1\nline 2");
    expect(d.log).toEqual(["create:textarea", "append", "exec:copy", "remove", "refocus"]);
    expect(d.attached).toBeUndefined(); // the helper textarea is cleaned up
  });

  it("falls back when writeText rejects (permission denied)", async () => {
    const d = fakeDoc();
    const env: ClipboardEnv = { clipboard: { writeText: () => Promise.reject(new Error("denied")) }, document: d.doc };
    expect(await copyText("x", env)).toBe(true);
    expect(d.copied).toBe("x");
  });

  it("reports failure (never throws) when both paths fail", async () => {
    const off = fakeDoc({ execResult: false });
    expect(await copyText("x", { clipboard: undefined, document: off.doc })).toBe(false);
    const boom = fakeDoc({ execThrows: true });
    expect(await copyText("x", { clipboard: undefined, document: boom.doc })).toBe(false);
    expect(boom.attached).toBeUndefined();
    expect(await copyText("x", { clipboard: undefined, document: undefined })).toBe(false);
  });
});
