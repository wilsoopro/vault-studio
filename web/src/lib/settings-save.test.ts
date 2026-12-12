/**
 * web/src/lib/settings-save.test.ts — the one sticky Save's registry: unsaved
 * while any form is, one press saves every form with edits, and a failure
 * stops the run without losing the forms after it.
 */
import { describe, expect, it, vi } from "vitest";
import { createSaveRegistry } from "./settings-save";

const ok = () => vi.fn(async () => undefined);

describe("createSaveRegistry", () => {
  it("is unsaved while any form holds edits, and names them in the order they first reported", () => {
    const r = createSaveRegistry();
    r.report("main", false, ok());
    r.report("agents", false, ok());
    r.report("home", false, ok());
    expect(r.dirty()).toBe(false);
    r.report("home", true, ok());
    r.report("main", true, ok());
    expect(r.dirty()).toBe(true);
    expect(r.dirtyIds()).toEqual(["main", "home"]);
    r.report("main", false, ok());
    r.report("home", false, ok());
    expect(r.dirty()).toBe(false);
  });

  it("one press saves every form with edits and no other", async () => {
    const r = createSaveRegistry();
    const main = ok();
    const agents = ok();
    const home = ok();
    r.report("main", true, main);
    r.report("agents", false, agents);
    r.report("home", true, home);
    await r.saveAll();
    expect(main).toHaveBeenCalledTimes(1);
    expect(home).toHaveBeenCalledTimes(1);
    expect(agents).not.toHaveBeenCalled();
  });

  it("the first failure stops the run and is thrown; the forms after it are not saved", async () => {
    const r = createSaveRegistry();
    const main = ok();
    const agents = vi.fn(async () => {
      throw new Error("name is required");
    });
    const home = ok();
    r.report("main", true, main);
    r.report("agents", true, agents);
    r.report("home", true, home);
    await expect(r.saveAll()).rejects.toThrow("name is required");
    expect(main).toHaveBeenCalledTimes(1);
    expect(home).not.toHaveBeenCalled();
    // Still unsaved, so the leave guard still asks.
    expect(r.dirtyIds()).toContain("home");
  });

  it("a form that comes clean while an earlier one saves is skipped", async () => {
    const r = createSaveRegistry();
    const home = ok();
    r.report("main", true, async () => r.report("home", false, home));
    r.report("home", true, home);
    await r.saveAll();
    expect(home).not.toHaveBeenCalled();
  });

  it("tells listeners only when a form's unsaved state changes, and a form that goes away is clean", () => {
    const r = createSaveRegistry();
    const listener = vi.fn();
    const stop = r.subscribe(listener);
    r.report("agents", false, ok());
    expect(listener).not.toHaveBeenCalled();
    r.report("agents", true, ok());
    r.report("agents", true, ok());
    expect(listener).toHaveBeenCalledTimes(1);
    // The agent editor unmounts with edits in it: nothing is left to guard.
    r.report("agents", false, undefined);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(r.dirty()).toBe(false);
    stop();
    r.report("agents", true, ok());
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
