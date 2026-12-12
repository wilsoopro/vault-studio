/**
 * web/src/lib/tool-facts.test.ts — the shared store of "can this computer run
 * the optional tools": one fetch for many screens, a failed read is retried
 * once and never stored as "cannot use", and a refresh brings in new answers.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const slackerStatus = vi.fn();
const listDesktopApps = vi.fn();
vi.mock("../api/client", () => ({ api: { slackerStatus, listDesktopApps } }));

type Facts = typeof import("./tool-facts");

/** A fresh copy of the module: its state is per page load. */
async function load(): Promise<Facts> {
  vi.resetModules();
  return import("./tool-facts");
}

const UNKNOWN = { siteDecoder: undefined, desktopApps: undefined, failed: { siteDecoder: false, desktopApps: false } };

beforeEach(() => {
  slackerStatus.mockReset();
  listDesktopApps.mockReset();
  slackerStatus.mockResolvedValue({ detected: true, installed: false });
  listDesktopApps.mockResolvedValue({ supported: false, apps: [] });
});

describe("tool facts store", () => {
  it("is unknown before any screen asks, and reads nothing", async () => {
    const facts = await load();
    expect(facts.getToolFacts()).toEqual(UNKNOWN);
    expect(slackerStatus).not.toHaveBeenCalled();
    expect(listDesktopApps).not.toHaveBeenCalled();
  });

  it("many screens share a single fetch", async () => {
    const facts = await load();
    const stop = [facts.subscribeToolFacts(() => {}), facts.subscribeToolFacts(() => {}), facts.subscribeToolFacts(() => {})];
    // The Site Decoder page asks again as it opens: it joins the running read.
    await facts.refreshToolFacts();
    expect(slackerStatus).toHaveBeenCalledTimes(1);
    expect(listDesktopApps).toHaveBeenCalledTimes(1);
    expect(facts.getToolFacts()).toEqual({ siteDecoder: true, desktopApps: false, failed: { siteDecoder: false, desktopApps: false } });
    stop.forEach((off) => off());
  });

  it("tells its listeners when an answer arrives", async () => {
    const facts = await load();
    const heard = vi.fn();
    facts.subscribeToolFacts(heard);
    await facts.refreshToolFacts();
    expect(heard).toHaveBeenCalled();
  });

  it("a read that fails once is tried again and the answer is used", async () => {
    slackerStatus.mockRejectedValueOnce(new Error("slow")).mockResolvedValue({ detected: false, installed: true });
    const facts = await load();
    await facts.refreshToolFacts();
    expect(slackerStatus).toHaveBeenCalledTimes(2);
    expect(facts.getToolFacts().siteDecoder).toBe(true);
    expect(facts.getToolFacts().failed.siteDecoder).toBe(false);
  });

  it("a read that fails twice stays unknown, is marked failed, and is not stored as cannot-use", async () => {
    slackerStatus.mockRejectedValue(new Error("down"));
    const facts = await load();
    await facts.refreshToolFacts();
    expect(slackerStatus).toHaveBeenCalledTimes(2);
    expect(facts.getToolFacts().siteDecoder).toBeUndefined();
    expect(facts.getToolFacts().failed).toEqual({ siteDecoder: true, desktopApps: false });
    // The other fact is not held back by the failure.
    expect(facts.getToolFacts().desktopApps).toBe(false);
  });

  it("a later refresh recovers from a failed read", async () => {
    slackerStatus.mockRejectedValue(new Error("down"));
    const facts = await load();
    await facts.refreshToolFacts();
    slackerStatus.mockReset();
    slackerStatus.mockResolvedValue({ detected: true, installed: true });
    await facts.refreshToolFacts();
    expect(facts.getToolFacts().siteDecoder).toBe(true);
    expect(facts.getToolFacts().failed.siteDecoder).toBe(false);
  });

  it("a failed refresh keeps the earlier answer", async () => {
    const facts = await load();
    await facts.refreshToolFacts();
    slackerStatus.mockReset();
    slackerStatus.mockRejectedValue(new Error("down"));
    await facts.refreshToolFacts();
    expect(facts.getToolFacts().siteDecoder).toBe(true);
    expect(facts.getToolFacts().failed.siteDecoder).toBe(false);
  });

  it("a forced refresh (after a settings save) reads again and its answer wins over the older read", async () => {
    let answerOld: (s: { detected: boolean; installed: boolean }) => void = () => {};
    slackerStatus.mockReturnValueOnce(new Promise((resolve) => { answerOld = resolve; }));
    const facts = await load();
    const older = facts.refreshToolFacts();
    slackerStatus.mockResolvedValue({ detected: false, installed: true });
    await facts.refreshToolFacts({ force: true });
    expect(slackerStatus).toHaveBeenCalledTimes(2);
    expect(facts.getToolFacts().siteDecoder).toBe(true);
    // The read from before the save answers late: it is dropped.
    answerOld({ detected: false, installed: false });
    await older;
    expect(facts.getToolFacts().siteDecoder).toBe(true);
  });
});

describe("siteDecoderAvailable", () => {
  it("is true when the program was found or the saved command resolves", async () => {
    const { siteDecoderAvailable } = await load();
    expect(siteDecoderAvailable({ detected: true, installed: false })).toBe(true);
    expect(siteDecoderAvailable({ detected: false, installed: true })).toBe(true);
    expect(siteDecoderAvailable({ detected: false, installed: false })).toBe(false);
  });
});
