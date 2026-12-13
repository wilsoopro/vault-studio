/**
 * web/src/lib/folders.test.ts — S2: the folder picker's breadcrumbs, its
 * "Use this folder" rule, the root list edits, and the picker view rendered
 * with react-dom/server (folders only, the up row, a disabled Use button
 * when the rule is not met, the server's refusal shown).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { FsDirsResponse } from "@shared/types";
import { FolderPickerView } from "../components/FolderPicker";
import { addBrainLine, addRoot, brainLines, childPath, crumbs, pickProblem, removeBrainLine, removeRoot } from "./folders";

const listing = (over: Partial<FsDirsResponse> = {}): FsDirsResponse => ({
  path: "/srv/work",
  parent: "/srv",
  insideRoot: false,
  gitTop: false,
  entries: [
    { name: "notes", git: false },
    { name: "repo", git: true },
  ],
  hidden: 2,
  truncated: false,
  ...over,
});

const noop = (): void => undefined;

describe("folders helpers", () => {
  it("crumbs splits POSIX and Windows paths into clickable ancestors", () => {
    expect(crumbs("/srv/work")).toEqual([
      { label: "/", path: "/" },
      { label: "srv", path: "/srv" },
      { label: "work", path: "/srv/work" },
    ]);
    expect(crumbs("/")).toEqual([{ label: "/", path: "/" }]);
    expect(crumbs("C:\\Users\\me")).toEqual([
      { label: "C:", path: "C:\\" },
      { label: "Users", path: "C:\\Users" },
      { label: "me", path: "C:\\Users\\me" },
    ]);
    expect(childPath("/srv/work", "a")).toBe("/srv/work/a");
    expect(childPath("/", "srv")).toBe("/srv");
    expect(childPath("C:\\Users", "me")).toBe("C:\\Users\\me");
  });

  it("pickProblem enforces inside-a-root and git-top-level", () => {
    expect(pickProblem(listing(), {})).toBeNull();
    expect(pickProblem(listing(), { insideRoot: true })).toMatch(/inside one of the workspace roots/);
    expect(pickProblem(listing({ insideRoot: true }), { insideRoot: true, gitTop: true })).toMatch(/git checkout/);
    expect(pickProblem(listing({ insideRoot: true, gitTop: true }), { insideRoot: true, gitTop: true })).toBeNull();
    expect(pickProblem(undefined, {})).toMatch(/Open a folder/);
  });

  it("addRoot / removeRoot / addBrainLine never duplicate and never empty the roots", () => {
    expect(addRoot(["/a"], "/b")).toEqual(["/a", "/b"]);
    expect(addRoot(["/a"], "/a")).toEqual(["/a"]);
    expect(removeRoot(["/a", "/b"], "/a")).toEqual(["/b"]);
    expect(removeRoot(["/a"], "/a")).toEqual({ error: expect.stringMatching(/at least one/) });
    expect(addBrainLine("/v/P\n\n", "/v/Q")).toBe("/v/P\n/v/Q");
    expect(addBrainLine("/v/P", "/v/P")).toBe("/v/P");
    expect(addBrainLine("", "/v/P")).toBe("/v/P");
  });

  it("brainLines_textWithBlankLines_listsEachFolderOnce", () => {
    expect(brainLines(" /v/P \n\n/v/Q\n")).toEqual(["/v/P", "/v/Q"]);
    expect(brainLines("")).toEqual([]);
  });

  it("removeBrainLine_oneRowRemoved_keepsTheOthersInTheStoredForm", () => {
    expect(removeBrainLine("/v/P\n/v/Q\n/v/R", "/v/Q")).toBe("/v/P\n/v/R");
    expect(removeBrainLine("/v/P", "/v/P")).toBe("");
    expect(removeBrainLine("/v/P", "/v/missing")).toBe("/v/P");
  });
});

describe("FolderPickerView", () => {
  it("lists folders with a git chip, the up row and the hidden count, and offers Use when the rule holds", () => {
    const html = renderToStaticMarkup(
      <FolderPickerView title="Add a folder" listing={listing()} error={undefined} loading={false} rule={{}} onOpen={noop} onUse={noop} onClose={noop} />,
    );
    expect(html).toContain('data-testid="folder-picker-dir-notes"');
    expect(html).toContain('data-testid="folder-picker-dir-repo"');
    expect(html).toMatch(/folder-picker-dir-repo[\s\S]*?>code project</);
    expect(html).toContain('data-testid="folder-picker-up"');
    expect(html).toContain("2 hidden or protected folders not shown.");
    expect(html).toMatch(/aria-modal="true"/);
    expect(html).not.toMatch(/data-testid="folder-picker-use"[^>]*disabled/);
  });

  it("disables Use outside a root under the inside-root rule and shows a server refusal", () => {
    const html = renderToStaticMarkup(
      <FolderPickerView title="Pick" listing={listing({ parent: null })} error="that folder is a credential folder" loading={false} rule={{ insideRoot: true }} onOpen={noop} onUse={noop} onClose={noop} />,
    );
    expect(html).toMatch(/<button[^>]*data-testid="folder-picker-use"[^>]*disabled=""/);
    expect(html).toContain("Pick a folder inside one of the workspace roots.");
    expect(html).toContain("that folder is a credential folder");
    expect(html).not.toContain('data-testid="folder-picker-up"');
  });
});
