/**
 * web/src/lib/brain-folders.test.ts — the Vault Brain page's "Add a folder":
 * one handler allows the folder, adds it to the Brain and rescans, and each
 * failure is one line that ends with the fix.
 */
import { describe, expect, it } from "vitest";
import {
  addBrainFolder,
  BRAIN_PAGE_HINT,
  FOLDER_ACCESS_LINE,
  FOLDER_GRANT_HELP,
  foundLine,
  GOOGLE_DRIVE_HINT,
  removeFolderAccess,
  sameFolder,
  starterLine,
  trimFolder,
  type AddBrainFolderDeps,
  type RemoveFolderAccessDeps,
} from "./brain-folders";

function fakes(over: Partial<AddBrainFolderDeps> = {}) {
  const calls: string[] = [];
  const deps: AddBrainFolderDeps = {
    allowedRoots: async () => {
      calls.push("allowedRoots");
      return ["/work"];
    },
    saveAllowedRoots: async (roots) => {
      calls.push(`saveAllowedRoots ${roots.join(",")}`);
    },
    saveBrainRoots: async (roots) => {
      calls.push(`saveBrainRoots ${roots.join(",")}`);
    },
    rebuild: async () => {
      calls.push("rebuild");
      return { projects: 6 };
    },
    ...over,
  };
  return { deps, calls };
}
const input = { folder: "/drive/notes", insideRoot: false, brainRoots: ["/work/brain"], projectsBefore: 2 };

describe("addBrainFolder", () => {
  it("allows the folder, adds it to the Brain, rescans, and counts the new projects", async () => {
    const { deps, calls } = fakes();
    // `access` says what this add changed: the folder joined both lists.
    expect(await addBrainFolder(input, deps)).toEqual({ ok: true, folder: "/drive/notes", added: true, found: 4, access: { folder: "/drive/notes", allowed: true } });
    expect(calls).toEqual(["allowedRoots", "saveAllowedRoots /work,/drive/notes", "saveBrainRoots /work/brain,/drive/notes", "rebuild"]);
  });

  it("leaves the allowed folders alone when the folder is already inside one", async () => {
    const { deps, calls } = fakes();
    // Only the Brain's list changed, and `access` says so.
    expect(await addBrainFolder({ ...input, folder: "/work/notes", insideRoot: true }, deps)).toMatchObject({ access: { folder: "/work/notes", allowed: false } });
    expect(calls).toEqual(["saveBrainRoots /work/brain,/work/notes", "rebuild"]);
    // Already an allowed folder by name: no second copy either.
    const again = fakes();
    await addBrainFolder({ ...input, folder: "/work" }, again.deps);
    expect(again.calls).toEqual(["allowedRoots", "saveBrainRoots /work/brain,/work", "rebuild"]);
  });

  it("a trailing slash never makes a second copy of an allowed folder or a Brain folder", async () => {
    const allowed = fakes();
    await addBrainFolder({ ...input, folder: "/work/" }, allowed.deps);
    expect(allowed.calls).toEqual(["allowedRoots", "saveBrainRoots /work/brain,/work", "rebuild"]);
    const brain = fakes();
    expect(await addBrainFolder({ ...input, folder: "/work/brain/" }, brain.deps)).toEqual({ ok: true, folder: "/work/brain", added: false, found: 0 });
    expect(brain.calls).toEqual([]);
    const written = fakes({ allowedRoots: async () => ["/work/", "C:\\Notes\\"] });
    await addBrainFolder({ ...input, folder: "C:\\Notes" }, written.deps);
    expect(written.calls).toEqual(["saveBrainRoots /work/brain,C:\\Notes", "rebuild"]);
  });

  it("Found N is the server's count for this folder, not the change in the total", async () => {
    // Another folder lost two projects meanwhile: the total grew by 1, this folder gave 3.
    const { deps } = fakes({
      rebuild: async () => ({ projects: 3, folders: [{ folder: "/work/brain", projects: 0 }, { folder: "/drive/notes/", projects: 3 }] }),
    });
    expect(await addBrainFolder(input, deps)).toMatchObject({ ok: true, folder: "/drive/notes", added: true, found: 3 });
  });

  it("does nothing for a folder the Brain already has", async () => {
    const { deps, calls } = fakes();
    expect(await addBrainFolder({ ...input, folder: "/work/brain" }, deps)).toEqual({ ok: true, folder: "/work/brain", added: false, found: 0 });
    expect(calls).toEqual([]);
  });

  it("a refused folder is one line with the fix, and nothing else is saved", async () => {
    const { deps, calls } = fakes({
      saveAllowedRoots: async () => {
        throw new Error("that is a credential folder.");
      },
    });
    expect(await addBrainFolder(input, deps)).toEqual({ ok: false, error: "Could not allow that folder: that is a credential folder. Pick a different folder." });
    expect(calls).toEqual(["allowedRoots"]);
  });

  it("a Brain save that fails puts the allowed folders back", async () => {
    const { deps, calls } = fakes({
      saveBrainRoots: async () => {
        throw new Error("brain.roots: too many");
      },
    });
    const r = await addBrainFolder(input, deps);
    expect(r).toEqual({ ok: false, error: "Could not add it to Vault Brain: brain.roots: too many. Pick a different folder." });
    expect(calls).toEqual(["allowedRoots", "saveAllowedRoots /work,/drive/notes", "saveAllowedRoots /work"]);
  });

  it("a scan that fails says the folder was added and to press Refresh", async () => {
    const { deps } = fakes({
      rebuild: async () => {
        throw new Error("the Brain scan failed: EIO");
      },
    });
    // The lists were changed and stayed changed: `access` lets a caller take the folder back off.
    expect(await addBrainFolder(input, deps)).toEqual({
      ok: false,
      error: "The folder was added, but reading it failed: the Brain scan failed: EIO. Press Refresh.",
      access: { folder: "/drive/notes", allowed: true },
    });
  });

  it("a failure before the lists changed carries no `access`", async () => {
    const { deps } = fakes({
      saveBrainRoots: async () => {
        throw new Error("no");
      },
    });
    expect(await addBrainFolder(input, deps)).not.toHaveProperty("access");
  });

  it("never reports a negative count", async () => {
    const { deps } = fakes({ rebuild: async () => ({ projects: 1 }) });
    expect(await addBrainFolder(input, deps)).toMatchObject({ ok: true, found: 0 });
  });
});

describe("removeFolderAccess", () => {
  /** Both lists as the server holds them; the saves replace them. */
  function lists(allowed: string[], brain: string[], over: Partial<RemoveFolderAccessDeps> = {}) {
    const state = { allowed, brain };
    const calls: string[] = [];
    const deps: RemoveFolderAccessDeps = {
      brainRoots: async () => [...state.brain],
      allowedRoots: async () => [...state.allowed],
      saveBrainRoots: async (roots) => {
        calls.push("saveBrainRoots");
        state.brain = roots;
      },
      saveAllowedRoots: async (roots) => {
        calls.push("saveAllowedRoots");
        state.allowed = roots;
      },
      rebuild: async () => {
        calls.push("rebuild");
      },
      ...over,
    };
    return { state, calls, deps };
  }

  it("removes only the one folder; a folder added meanwhile stays on both lists", async () => {
    // "/drive/later" joined both lists after the add that is being taken back.
    const l = lists(["/work", "/drive/notes", "/drive/later"], ["/work/brain", "/drive/notes/", "/drive/later"]);
    await removeFolderAccess({ folder: "/drive/notes", allowed: true }, l.deps);
    expect(l.state).toEqual({ allowed: ["/work", "/drive/later"], brain: ["/work/brain", "/drive/later"] });
    // The Brain's folders go first: they must lie inside the allowed folders.
    expect(l.calls).toEqual(["saveBrainRoots", "saveAllowedRoots", "rebuild"]);
  });

  it("an add that did not widen the allowed folders leaves them alone", async () => {
    const l = lists(["/work", "/drive/notes"], ["/work/brain", "/drive/notes"]);
    await removeFolderAccess({ folder: "/drive/notes", allowed: false }, l.deps);
    expect(l.state).toEqual({ allowed: ["/work", "/drive/notes"], brain: ["/work/brain"] });
    expect(l.calls).toEqual(["saveBrainRoots", "rebuild"]);
  });

  it("writes nothing when the folder is already gone, and a failed rescan is not an error", async () => {
    const l = lists(["/work"], ["/work/brain"], {
      rebuild: async () => {
        throw new Error("EIO");
      },
    });
    await expect(removeFolderAccess({ folder: "/drive/notes", allowed: true }, l.deps)).resolves.toBeUndefined();
    expect(l.calls).toEqual([]);
  });

  it("a save that fails is reported, so the caller can say the folder is still allowed", async () => {
    const l = lists(["/work", "/drive/notes"], ["/drive/notes"], {
      saveAllowedRoots: async () => {
        throw new Error("offline");
      },
    });
    await expect(removeFolderAccess({ folder: "/drive/notes", allowed: true }, l.deps)).rejects.toThrow("offline");
  });
});

describe("starterLine", () => {
  it("says how many projects the Brain has now, or one line with the fix", () => {
    expect(starterLine({ projects: 1 })).toEqual({ ok: true, text: "Starter made. Vault Brain now has 1 project." });
    expect(starterLine({ projects: 3 })).toEqual({ ok: true, text: "Starter made. Vault Brain now has 3 projects." });
    expect(starterLine({ error: new Error("that folder already has a STATE.md; it was left as it is") })).toEqual({
      ok: false,
      text: "Could not make the starter: that folder already has a STATE.md; it was left as it is. Pick a different folder.",
    });
  });

  it("the Google Drive hint is the brief's sentence", () => {
    expect(GOOGLE_DRIVE_HINT).toBe("Using Google Drive? Add your G:\\My Drive folder.");
  });
});

describe("the lines said before a folder is allowed", () => {
  const words = (s: string): number => s.split(/\s+/).filter(Boolean).length;

  it("every help line is 12 words or fewer", () => {
    expect(words(FOLDER_GRANT_HELP)).toBeLessThanOrEqual(12);
    expect(words(FOLDER_ACCESS_LINE)).toBeLessThanOrEqual(12);
    expect(words(BRAIN_PAGE_HINT)).toBeLessThanOrEqual(12);
    expect(words(GOOGLE_DRIVE_HINT)).toBeLessThanOrEqual(12);
  });

  it("the Settings field points to the Vault Brain page, not to a drive path it would refuse", () => {
    expect(BRAIN_PAGE_HINT).toContain("Vault Brain page");
    expect(BRAIN_PAGE_HINT).not.toContain("G:");
  });
});

describe("trimFolder and sameFolder", () => {
  it("drops trailing slashes but keeps a bare root", () => {
    expect(trimFolder("/a/b//")).toBe("/a/b");
    expect(trimFolder("/")).toBe("/");
    expect(trimFolder("C:\\")).toBe("C:\\");
    expect(trimFolder("G:\\My Drive\\")).toBe("G:\\My Drive");
    expect(sameFolder("/a/b", "/a/b/")).toBe(true);
    expect(sameFolder("/a/b", "/a/bc")).toBe(false);
  });
});

describe("foundLine", () => {
  it("says how many projects were found, or that there are none yet", () => {
    expect(foundLine({ added: true, found: 4 })).toBe("Found 4 projects.");
    expect(foundLine({ added: true, found: 1 })).toBe("Found 1 project.");
    expect(foundLine({ added: true, found: 0 })).toBe("Found no projects yet.");
    expect(foundLine({ added: false, found: 0 })).toBe("That folder is already in Vault Brain.");
  });
});
