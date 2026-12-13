/**
 * web/src/components/Sidebar.tsx — the session list. Sessions are grouped by
 * folder, searchable, and each row offers pin / rename / fork / delete. Clicking
 * a row opens it in the active pane.
 *
 * With an active project (left menu) the list shows that project's chats and
 * says so ("Showing <project>"), with one press for all chats. A chat's
 * folder is its project's key; the heading shows the project's name.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { SessionMeta } from "@shared/types";
import { useStore } from "../store";
import { activeProjectOf, chatGroupLabel, chatsForProject } from "../lib/projects";
import { CHAT_WORDS } from "../lib/chat-words";

export function Sidebar() {
  const sessions = useStore((s) => s.sessions);
  const panes = useStore((s) => s.panes);
  const activePaneId = useStore((s) => s.activePaneId);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const { newSession, openInPane, renameSession, pinSession, forkSession, deleteSession, setSettings, setSidebarOpen } = useStore();
  const [query, setQuery] = useState("");

  const activeSessionId = panes.find((p) => p.id === activePaneId)?.sessionId;

  // Chat follows the active project (left menu): the list shows that
  // project's chats, with one press to see every chat. Switching project
  // goes back to the project's own chats.
  const projects = useStore((s) => s.projects);
  const activeKey = useStore((s) => s.activeProjectKey);
  const activeProject = activeProjectOf(projects ?? [], activeKey);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => setShowAll(false), [activeProject?.key]);

  const grouped = useMemo(() => {
    const q = query.toLowerCase();
    const matched = chatsForProject(sessions, activeProject?.key, showAll).filter((s) => s.title.toLowerCase().includes(q));
    const groups = new Map<string, SessionMeta[]>();
    for (const s of matched) {
      const key = s.folder ?? "";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(s);
    }
    for (const list of groups.values()) {
      list.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
    }
    return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [sessions, query, activeProject?.key, showAll]);

  // ui-themes: on a phone (<= 768px, styles.css) the sidebar is an off-canvas
  // drawer opened from the topbar menu button; data-open drives it. On wider
  // screens the attribute is ignored and the sidebar is always shown. Opening
  // or creating a session closes the drawer so the chat is visible again.
  //
  // While open it is a modal dialog (role=dialog + aria-modal; App.tsx and
  // PaneGrid make everything behind it inert). Focus moves INTO it on open and
  // goes BACK to the menu button on every close route (Escape, backdrop,
  // choosing or creating a session): without that, closing from the keyboard
  // dropped focus on <body> as the drawer turned visibility:hidden.
  const asideRef = useRef<HTMLElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (sidebarOpen) {
      asideRef.current?.querySelector<HTMLElement>("[data-testid=new-session]")?.focus();
    } else if (wasOpen.current) {
      document.querySelector<HTMLElement>("[data-testid=sidebar-toggle]")?.focus();
    }
    wasOpen.current = sidebarOpen;
  }, [sidebarOpen]);

  // The drawer (and the inert background) only make sense at phone width:
  // close it if the viewport widens (rotation, desktop resize) while open.
  useEffect(() => {
    if (!sidebarOpen || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 768px)");
    const onChange = () => {
      if (!mq.matches) setSidebarOpen(false);
    };
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [sidebarOpen, setSidebarOpen]);

  // Inert stops Tab reaching the background, but past the drawer's last
  // control Tab would leave the page; wrap it (same pattern as ops.tsx's
  // ConfirmDialog) so keyboard focus stays in the open drawer.
  function onDrawerKeyDown(e: React.KeyboardEvent<HTMLElement>) {
    if (!sidebarOpen || e.key !== "Tab" || !asideRef.current) return;
    const focusables = [...asideRef.current.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex='-1'])")];
    if (focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  return (
    <>
      {sidebarOpen && <div className="vs-drawer-backdrop" data-testid="sidebar-backdrop" aria-hidden="true" onClick={() => setSidebarOpen(false)} />}
      <aside
        ref={asideRef}
        id="vs-sidebar"
        className="vs-sidebar"
        data-open={sidebarOpen}
        aria-label={CHAT_WORDS.list}
        data-testid="sidebar"
        onKeyDown={onDrawerKeyDown}
        {...(sidebarOpen ? { role: "dialog", "aria-modal": true } : {})}
      >
        <div style={{ padding: 10, borderBottom: "1px solid var(--border)" }}>
          <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
            <strong style={{ flex: 1, fontSize: 15 }}>{CHAT_WORDS.list}</strong>
            <button type="button" className="vs-btn-ghost vs-btn" aria-label="Settings" data-testid="open-settings" onClick={() => setSettings(true)}>⚙</button>
          </div>
          <button
            type="button"
            className="vs-btn"
            style={{ width: "100%", justifyContent: "center" }}
            data-testid="new-session"
            onClick={() => {
              setSidebarOpen(false);
              void newSession(activePaneId);
            }}
          >
            + {CHAT_WORDS.newChat}
          </button>
        </div>
        <div style={{ padding: 8 }}>
          <input className="vs-input" aria-label={CHAT_WORDS.search} data-testid="session-search" placeholder="Search…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        {activeProject && (
          <div data-testid="chat-project-filter" data-showing={showAll ? "all" : "project"} style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap", padding: "0 12px 8px", fontSize: 12, color: "var(--text-dim)" }}>
            <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{showAll ? "Showing all chats" : `Showing ${activeProject.name}`}</span>
            <button type="button" className="vs-link" data-testid="chat-project-filter-toggle" style={{ fontSize: 12 }} onClick={() => setShowAll((v) => !v)}>
              {showAll ? `Only ${activeProject.name}` : "All chats"}
            </button>
          </div>
        )}
        <div className="vs-scroll" style={{ flex: 1, padding: "0 8px 8px" }}>
          {grouped.map(([folder, list]) => (
            <div key={folder || "root"} style={{ marginBottom: 10 }}>
              {folder && <div data-testid="session-group" style={{ fontSize: 11, textTransform: "uppercase", color: "var(--text-faint)", padding: "6px 4px" }}>{chatGroupLabel(folder, projects ?? [])}</div>}
              {list.map((s) => (
                <div
                  key={s.id}
                  data-testid="session-row"
                  data-session-id={s.id}
                  className="vs-card vs-session-row"
                  style={{
                    padding: "6px 8px",
                    marginBottom: 6,
                    cursor: "pointer",
                    borderColor: s.id === activeSessionId ? "var(--accent)" : "var(--border)",
                  }}
                  onClick={() => {
                    setSidebarOpen(false);
                    void openInPane(activePaneId, s.id);
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={s.title}>
                      {s.pinned ? "📌 " : ""}
                      {s.title}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: 8, marginTop: 4 }} onClick={(e) => e.stopPropagation()}>
                    <button type="button" className="vs-link" data-testid="session-pin" style={{ fontSize: 12 }} onClick={() => void pinSession(s.id, !s.pinned)}>{s.pinned ? "Unpin" : "Pin"}</button>
                    <button
                      type="button"
                      className="vs-link"
                      data-testid="session-rename"
                      style={{ fontSize: 12 }}
                      onClick={() => {
                        const title = window.prompt(CHAT_WORDS.rename, s.title);
                        if (title) void renameSession(s.id, title);
                      }}
                    >
                      Rename
                    </button>
                    <button type="button" className="vs-link" data-testid="session-fork" style={{ fontSize: 12 }} onClick={() => void forkSession(s.id)}>Fork</button>
                    <button
                      type="button"
                      className="vs-link"
                      data-testid="session-delete"
                      style={{ fontSize: 12, color: "var(--danger)" }}
                      onClick={() => {
                        if (window.confirm(`Delete "${s.title}"?`)) void deleteSession(s.id);
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ))}
          {sessions.length === 0 && <div style={{ color: "var(--text-faint)", padding: 10, fontSize: 13 }} data-testid="chats-empty">{CHAT_WORDS.noChats}</div>}
          {sessions.length > 0 && activeProject && !showAll && grouped.length === 0 && !query && (
            <div data-testid="chat-project-empty" style={{ color: "var(--text-faint)", padding: 10, fontSize: 13 }}>{CHAT_WORDS.noChatsInProject}</div>
          )}
        </div>
      </aside>
    </>
  );
}
