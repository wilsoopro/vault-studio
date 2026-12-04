/**
 * web/src/components/Transcript.tsx — renders a session's chat items and wires
 * the inline approval card + clickable option chips back to the store.
 *
 * ui-themes: user and assistant turns are distinct "message" blocks (role
 * label, avatar, timestamp; user right-aligned on a tinted bubble, assistant
 * left with a neutral body). Tool, approval and error items keep their own
 * card styles so they never read as prose. The column is capped to a readable
 * line length (styles.css .vs-transcript-col).
 */
import { useEffect, useRef } from "react";
import { useStore, type ChatState } from "../store";
import { ApprovalCard, DiffCard, LessonsAppliedChip, Markdown, OptionsChips, TokenCostBadge, ToolCallCard, parseOptions } from "./cards";
import { ProviderSetupPrompt } from "./OnboardingPrompts";
import { sessionProviderPrompt, showProviderPrompt } from "../lib/onboarding";
import { friendlyError, type FixAction } from "../lib/friendly-errors";
import { CLI_AGENT_SPEC } from "../lib/cli-agent";
import { api } from "../api/client";

/** HH:MM for the message label; the full local date/time is the tooltip. */
function MessageTime({ at }: { at?: number }) {
  if (at === undefined) return null;
  const d = new Date(at);
  return (
    <time className="vs-msg-time" dateTime={d.toISOString()} title={d.toLocaleString()}>
      {d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
    </time>
  );
}

export function Transcript({ sessionId, paneId }: { sessionId?: string; paneId: string }) {
  const chat = useStore((s) => (sessionId ? s.chats[sessionId] : undefined)) as ChatState | undefined;
  const theme = useStore((s) => s.theme);
  const resolveApproval = useStore((s) => s.resolveApproval);
  const patchPane = useStore((s) => s.patchPane);
  const panes = useStore((s) => s.panes);
  // S1 onboarding: the pane's provider type, for the "Set up a provider" prompt.
  const providerType = useStore((s) => {
    const name = s.panes.find((p) => p.id === paneId)?.provider ?? s.config?.defaultProvider;
    return name && s.config && Object.hasOwn(s.config.providers, name) ? s.config.providers[name]?.type : undefined;
  });
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [chat?.items.length, chat?.streaming]);

  if (!sessionId) {
    return (
      <div className="vs-scroll vs-empty" data-testid="empty-transcript">
        <div className="vs-empty-inner">
          <div className="vs-empty-icon" aria-hidden="true">✦</div>
          <div className="vs-empty-title">No session in this pane</div>
          <div className="vs-empty-sub">Pick a session from the sidebar or start typing to create one.</div>
          {showProviderPrompt({ providerType }) && <ProviderSetupPrompt />}
          <ul className="vs-empty-tips">
            <li>
              <kbd>Enter</kbd> sends, <kbd>Shift</kbd>+<kbd>Enter</kbd> adds a line
            </li>
            <li>
              <span className="mono">/model</span>, <span className="mono">/agent</span>, <span className="mono">/clear</span> work in the composer
            </li>
            <li>
              <kbd>Ctrl</kbd>+<kbd>K</kbd> opens the command palette
            </li>
          </ul>
        </div>
      </div>
    );
  }

  const items = chat?.items ?? [];
  // S1 onboarding: a fresh mock chat, or a send that failed on credentials /
  // provider set-up, offers Settings → Providers under the transcript.
  const providerPrompt = sessionProviderPrompt(items, providerType);

  /** The one next step an error card offers. */
  async function fix(kind: FixAction) {
    const s = useStore.getState();
    switch (kind) {
      case "use-cli-agent":
        if (!s.agents.some((a) => a.name === "cli")) await s.saveAgent(CLI_AGENT_SPEC);
        patchPane(paneId, { agent: "cli" });
        return;
      case "aws-sign-in":
        await api.awsLogin().catch(() => s.openProviderSetup());
        return;
      case "open-providers":
        s.openProviderSetup();
        return;
      case "open-budget":
        s.openBudgetSetup();
        return;
      case "open-command-centre":
        s.setView("command-centre");
        return;
      case "pick-model":
        document.querySelector<HTMLElement>(`[data-pane-id="${paneId}"] [data-testid="composer-summary"], [data-pane-id="${paneId}"] [data-testid="model-picker"]`)?.focus();
        return;
      case "retry":
        await s.retryLast(paneId);
        return;
    }
  }

  function pickOption(choice: string) {
    const pane = panes.find((p) => p.id === paneId);
    patchPane(paneId, { draft: (pane?.draft ? pane.draft + " " : "") + choice });
  }

  return (
    <div className="vs-scroll vs-transcript" data-testid="transcript">
      <div className="vs-transcript-col">
        {items.map((item, i) => {
          if (item.kind === "user") {
            return (
              <article key={i} className="vs-msg vs-msg-user" aria-label="You">
                <div className="vs-msg-meta" data-testid="message-meta">
                  <span className="vs-msg-role">You</span>
                  <MessageTime at={item.at} />
                </div>
                <div className="vs-msg-body" data-testid="user-message">
                  {item.text}
                </div>
              </article>
            );
          }
          if (item.kind === "assistant") {
            const opts = parseOptions(item.text);
            return (
              <article key={i} className="vs-msg vs-msg-assistant" aria-label="Assistant" aria-busy={item.streaming ? true : undefined} data-testid="assistant-message">
                <div className="vs-msg-meta" data-testid="message-meta">
                  <span className="vs-avatar vs-avatar-assistant" aria-hidden="true">✦</span>
                  <span className="vs-msg-role">Assistant{item.streaming ? " · …" : ""}</span>
                  <MessageTime at={item.at} />
                </div>
                <div className="vs-msg-body">
                  <Markdown text={item.text} theme={theme} />
                  <OptionsChips options={opts} onPick={pickOption} />
                  <LessonsAppliedChip ids={item.lessonsApplied} />
                </div>
              </article>
            );
          }
          if (item.kind === "tool") {
            return (
              <div key={i} className="vs-item-card">
                <ToolCallCard tool={item} />
                {item.approvalPending && (
                  <ApprovalCard tool={item} onDecision={(decision, editedArgs) => void resolveApproval(sessionId, item.id, decision, editedArgs)} />
                )}
              </div>
            );
          }
          if (item.kind === "diff") return <DiffCard key={i} path={item.path} unified={item.unified} />;
          // Errors are styled as errors, not prose. Only a live, new error is
          // announced (role=alert); one restored from history is just shown,
          // so reopening a session does not read out every past failure.
          // A repeat of the error just above adds nothing; show it once.
          const prev = items[i - 1];
          if (prev?.kind === "error" && prev.message === item.message) return null;
          const friendly = friendlyError(item.message);
          if (!friendly) {
            return (
              <div key={i} className="vs-card vs-error-card" role={item.live ? "alert" : undefined} data-testid="error-item">
                <span className="vs-error-icon" aria-hidden="true">⚠</span>
                <span className="vs-error-text">{item.message}</span>
              </div>
            );
          }
          return (
            <div key={i} className="vs-card vs-error-card" role={item.live ? "alert" : undefined} data-testid="error-item" data-friendly="true">
              <span className="vs-error-icon" aria-hidden="true">⚠</span>
              <div className="vs-error-text" style={{ flex: 1, minWidth: 0 }}>
                <strong>{friendly.title}</strong>
                <div style={{ marginTop: 2 }}>{friendly.hint}</div>
                <details style={{ marginTop: 4, fontSize: 12, opacity: 0.8 }}>
                  <summary style={{ cursor: "pointer" }}>Details</summary>
                  <span className="mono" style={{ overflowWrap: "anywhere" }}>{item.message}</span>
                </details>
              </div>
              {friendly.action && (
                <button type="button" className="vs-btn" data-testid={`error-fix-${friendly.action.kind}`} onClick={() => void fix(friendly.action!.kind)}>
                  {friendly.action.label}
                </button>
              )}
            </div>
          );
        })}
        {providerPrompt && <ProviderSetupPrompt />}
        {chat?.usage && (
          <div style={{ marginTop: 8 }}>
            <TokenCostBadge usage={chat.usage} />
          </div>
        )}
        <div ref={endRef} />
      </div>
    </div>
  );
}
