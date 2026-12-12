/**
 * web/src/store.projects.test.ts — the store's project list: a failed read
 * is remembered as an error (never as an empty list), the Brain's own
 * failure is carried beside a good read, and a new chat is filed under the
 * active project's key.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionMeta } from "@shared/types";
import type { StudioProject } from "@shared/projects";
import { api, subscribeSession } from "./api/client";
import { useStore } from "./store";

vi.mock("./api/client", () => ({
  login: vi.fn(),
  subscribeSession: vi.fn(),
  api: { listProjects: vi.fn(), createSession: vi.fn(), listSessions: vi.fn(), loadSession: vi.fn() },
}));

const demo: StudioProject = { key: "/work/demo", name: "Demo", path: "/work/demo", git: true };
const twin: StudioProject = { key: "/other/demo", name: "Demo", path: "/other/demo", git: true };

const initial = useStore.getState();
beforeEach(() => {
  useStore.setState(initial, true);
  vi.resetAllMocks();
});

describe("refreshProjects", () => {
  it("a failed first read is an error, not an empty list", async () => {
    vi.mocked(api.listProjects).mockRejectedValue(new Error("offline"));
    await useStore.getState().refreshProjects();
    expect(useStore.getState().projectsError).toBe(true);
    // Still undefined: an empty array would read as "No projects yet".
    expect(useStore.getState().projects).toBeUndefined();
  });

  it("a failed later read keeps the list that was there, and a good read clears the error", async () => {
    vi.mocked(api.listProjects).mockResolvedValueOnce({ projects: [demo], brainError: false });
    await useStore.getState().refreshProjects();
    vi.mocked(api.listProjects).mockRejectedValueOnce(new Error("offline"));
    await useStore.getState().refreshProjects();
    expect(useStore.getState()).toMatchObject({ projects: [demo], projectsError: true });
    vi.mocked(api.listProjects).mockResolvedValueOnce({ projects: [demo, twin], brainError: false });
    await useStore.getState().refreshProjects();
    expect(useStore.getState()).toMatchObject({ projects: [demo, twin], projectsError: false, projectsBrainError: false });
  });

  it("carries the Brain's failure beside the Builds projects that were read", async () => {
    vi.mocked(api.listProjects).mockResolvedValueOnce({ projects: [demo], brainError: true });
    await useStore.getState().refreshProjects();
    expect(useStore.getState()).toMatchObject({ projects: [demo], projectsError: false, projectsBrainError: true });
    vi.mocked(api.listProjects).mockResolvedValueOnce({ projects: [demo], brainError: false });
    await useStore.getState().refreshProjects();
    expect(useStore.getState().projectsBrainError).toBe(false);
  });
});

describe("a new chat is filed under the active project", () => {
  const meta = (over: Partial<SessionMeta>): SessionMeta => ({ id: "s1", title: "New session", createdAt: 1, updatedAt: 1, pinned: false, ...over });
  function arrange(): void {
    // Opening the new chat subscribes to its stream; the stream itself is not under test.
    vi.mocked(subscribeSession).mockReturnValue({ close: vi.fn() } as unknown as ReturnType<typeof subscribeSession>);
    vi.mocked(api.createSession).mockImplementation(async (m) => meta(m));
    vi.mocked(api.listSessions).mockResolvedValue([]);
    vi.mocked(api.loadSession).mockResolvedValue({ meta: meta({}), turns: [] } as unknown as Awaited<ReturnType<typeof api.loadSession>>);
  }
  const paneId = (): string => useStore.getState().panes[0]!.id;

  it("by the project's key, so two projects with one name stay apart", async () => {
    arrange();
    useStore.setState({ projects: [demo, twin], activeProjectKey: twin.key });
    await useStore.getState().newSession(paneId());
    expect(vi.mocked(api.createSession).mock.calls[0]![0]).toMatchObject({ folder: "/other/demo" });
  });

  it("with All projects, or a project that is gone, the chat has no folder", async () => {
    arrange();
    useStore.setState({ projects: [demo], activeProjectKey: undefined });
    await useStore.getState().newSession(paneId());
    useStore.setState({ activeProjectKey: "/work/gone" });
    await useStore.getState().newSession(paneId());
    expect(vi.mocked(api.createSession).mock.calls.map((c) => "folder" in c[0])).toEqual([false, false]);
  });
});
