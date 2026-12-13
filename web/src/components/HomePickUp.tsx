/**
 * web/src/components/HomePickUp.tsx — "Pick up where you left off" on Home in
 * Simple view: a plain list of the newest chats (each opens in Chat) and, when
 * one is chosen, the active project (opens Projects).
 */
import { useStore } from "../store";
import { chatTimeLabel, recentChats } from "../lib/home";
import { activeProjectOf } from "../lib/projects";

export function HomePickUp({ now, tz }: { now: Date; tz: string | undefined }) {
  const sessions = useStore((s) => s.sessions);
  const loaded = useStore((s) => s.sessionsLoaded);
  const projects = useStore((s) => s.projects);
  const activeKey = useStore((s) => s.activeProjectKey);
  const activePaneId = useStore((s) => s.activePaneId);
  const openInPane = useStore((s) => s.openInPane);
  const setView = useStore((s) => s.setView);
  const chats = recentChats(sessions);
  const project = activeProjectOf(projects ?? [], activeKey);

  const openChat = (id: string) => {
    setView("chat");
    void openInPane(activePaneId, id);
  };

  return (
    <section className="vs-home-pickup" aria-labelledby="home-pickup-title" data-testid="home-pickup">
      <h2 id="home-pickup-title">Pick up where you left off</h2>
      {!loaded ? (
        <p className="vs-home-pickup-note" role="status" data-testid="home-pickup-loading">Loading your chats…</p>
      ) : chats.length === 0 && !project ? (
        <p className="vs-home-pickup-note" data-testid="home-pickup-empty">Your chats will show here.</p>
      ) : (
        <ul className="vs-home-pickup-list">
          {chats.map((s) => (
            <li key={s.id}>
              <button type="button" data-testid="home-pickup-chat" data-session-id={s.id} onClick={() => openChat(s.id)}>
                <span className="vs-home-pickup-name" title={s.title}>{s.title}</span>
                <time dateTime={new Date(s.updatedAt).toISOString()}>{chatTimeLabel(s.updatedAt, now, tz)}</time>
              </button>
            </li>
          ))}
          {project && (
            <li>
              <button type="button" data-testid="home-pickup-project" onClick={() => setView("builds")}>
                <span className="vs-home-pickup-name" title={project.name}>{project.name}</span>
                <span>Project</span>
              </button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}
