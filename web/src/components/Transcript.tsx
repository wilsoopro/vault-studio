/**
 * web/src/components/Transcript.tsx — renders a session's chat items and wires
 * the inline approval card + clickable option chips back to the store.
 *
 * ui-themes: user and assistant turns are distinct "message" blocks (role
 * label, avatar, timestamp; user right-aligned on a tinted bubble, assistant
 * left with a neutral body). Tool, approval and error items keep their own
 * card styles so they never read as prose. The column is capped to a readable
 * line length (styles.css .vs-transcript-col).
 *
 * Chat window UX: the view follows a streaming reply until the reader scrolls
 * up, then offers "Jump to latest" (useTranscriptFollow). Each item renders
 * through a memoised row, so a streamed chunk re-renders only the message it
 * changed; typing in the composer re-renders nothing here (the pane list is
 * read inside handlers, not subscribed to).
 */
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore, type ChatItem, type ChatState, type ToolItem } from "../store";
import { ApprovalCard, DiffCard, LessonsAppliedChip, Markdown, OptionsChips, TokenCostBadge, ToolCallCard, parseOptions } from "./cards";
import { ProviderSetupPrompt } from "./OnboardingPrompts";
import { sessionProviderPrompt, showProviderPrompt } from "../lib/onboarding";
import { NEW_CHAT_LINE, startersFor } from "../lib/starters";
import { CHAT_WORDS, noChatOpenHelp } from "../lib/chat-words";
import { useShowAllTools } from "../lib/rail-mode";
import { friendlyError, type FixAction } from "../lib/friendly-errors";
import { CLI_AGENT_SPEC } from "../lib/cli-agent";
import type { ThemeId } from "../lib/theme";
import { api } from "../api/client";
import { focusComposerAtEnd } from "../lib/composer-focus";
import { copyText } from "../lib/clipboard";
import { useTranscriptFollow } from "./useTranscriptFollow";

type UserItem = Extract<ChatItem, { kind: "user" }>;
type AssistantItem = Extract<ChatItem, { kind: "assistant" }>;
type DiffItem = Extract<ChatItem, { kind: "diff" }>;
type ErrorItem = Extract<ChatItem, { kind: "error" }>;

const NO_ITEMS: ChatItem[] = [];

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

/** The one next step an error card offers. */
async function runFix(kind: FixAction, paneId: string): Promise<void> {
  const s = useStore.getState();
  switch (kind) {
    case "use-cli-agent":
      if (!s.agents.some((a) => a.name === "cli")) await s.saveAgent(CLI_AGENT_SPEC);
      s.patchPane(paneId, { agent: "cli" });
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
      // Opens the pane's model picker (the chip's own click).
      document.querySelector<HTMLElement>(`[data-pane-id="${paneId}"] [data-testid="model-picker"]`)?.click();
      return;
    case "retry":
      // retryLast sends a message the server never took (kept on its error
      // card), else the last message sent.
      await s.retryLast(paneId);
      return;
  }
}

/** Copy a whole message (its markdown source for a reply). The label says how it went for a moment. */
function CopyMessageButton({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), 1500);
    return () => window.clearTimeout(timer);
  }, [state]);
  return (
    <button
      type="button"
      className="vs-msg-copy"
      data-testid="message-copy"
      data-state={state}
      aria-label={state === "copied" ? "Copied the message" : state === "failed" ? "Copy failed" : "Copy message"}
      onClick={() => void copyText(text).then((ok) => setState(ok ? "copied" : "failed"))}
    >
      {state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy"}
    </button>
  );
}

const UserMessage = memo(function UserMessage({ item }: { item: UserItem }) {
  return (
    <article className="vs-msg vs-msg-user" aria-label="You">
      <div className="vs-msg-meta" data-testid="message-meta">
        <CopyMessageButton text={item.text} />
        <span className="vs-msg-role">You</span>
        <MessageTime at={item.at} />
      </div>
      <div className="vs-msg-body" data-testid="user-message">
        {item.text}
        {item.images ? (
          <div className="vs-msg-attachments" data-testid="user-message-images">
            {item.images === 1 ? "1 image attached" : `${item.images} images attached`}
          </div>
        ) : null}
      </div>
    </article>
  );
});

const AssistantMessage = memo(function AssistantMessage({ item, theme, onPick }: { item: AssistantItem; theme: ThemeId; onPick: (choice: string) => void }) {
  const opts = parseOptions(item.text);
  return (
    <article className="vs-msg vs-msg-assistant" aria-label="Assistant" aria-busy={item.streaming ? true : undefined} data-testid="assistant-message">
      <div className="vs-msg-meta" data-testid="message-meta">
        <span className="vs-avatar vs-avatar-assistant" aria-hidden="true">✦</span>
        <span className="vs-msg-role">Assistant{item.streaming ? " · …" : ""}</span>
        <MessageTime at={item.at} />
        {/* Offered once the reply is complete. */}
        {!item.streaming && <CopyMessageButton text={item.text} />}
      </div>
      <div className="vs-msg-body">
        <Markdown text={item.text} theme={theme} streaming={item.streaming === true} />
        <OptionsChips options={opts} onPick={onPick} />
        <LessonsAppliedChip ids={item.lessonsApplied} />
      </div>
    </article>
  );
});

const ToolRow = memo(function ToolRow({ item, sessionId }: { item: ToolItem; sessionId: string }) {
  return (
    <div className="vs-item-card">
      <ToolCallCard tool={item} />
      {item.approvalPending && (
        <ApprovalCard tool={item} onDecision={(decision, editedArgs) => void useStore.getState().resolveApproval(sessionId, item.id, decision, editedArgs)} />
      )}
    </div>
  );
});

const DiffRow = memo(function DiffRow({ item }: { item: DiffItem }) {
  return <DiffCard path={item.path} unified={item.unified} />;
});

/**
 * Errors are styled as errors, not prose. Only a live, new error is announced
 * (role=alert); one restored from history is just shown, so reopening a
 * session does not read out every past failure.
 */
const ErrorRow = memo(function ErrorRow({ item, paneId }: { item: ErrorItem; paneId: string }) {
  const friendly = friendlyError(item.message);
  if (!friendly) {
    return (
      <div className="vs-card vs-error-card" role={item.live ? "alert" : undefined} data-testid="error-item">
        <span className="vs-error-icon" aria-hidden="true">⚠</span>
        <span className="vs-error-text">{item.message}</span>
      </div>
    );
  }
  return (
    <div className="vs-card vs-error-card" role={item.live ? "alert" : undefined} data-testid="error-item" data-friendly="true">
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
        <button type="button" className="vs-btn" data-testid={`error-fix-${friendly.action.kind}`} onClick={() => void runFix(friendly.action!.kind, paneId)}>
          {friendly.action.label}
        </button>
      )}
    </div>
  );
});

export const Transcript = memo(function Transcript({ sessionId, paneId }: { sessionId?: string; paneId: string }) {
  const chat = useStore((s) => (sessionId ? s.chats[sessionId] : undefined)) as ChatState | undefined;
  const theme = useStore((s) => s.theme);
  // S1 onboarding: the pane's provider type, for the "Set up a provider" prompt.
  const providerType = useStore((s) => {
    const name = s.panes.find((p) => p.id === paneId)?.provider ?? s.config?.defaultProvider;
    return name && s.config && Object.hasOwn(s.config.providers, name) ? s.config.providers[name]?.type : undefined;
  });
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const simple = !useShowAllTools();
  const isActivePane = useCallback(() => useStore.getState().activePaneId === paneId, [paneId]);
  const { showJump, jumpToLatest, followEnd } = useTranscriptFollow(scrollRef, contentRef, sessionId, isActivePane);
  const items = chat?.items ?? NO_ITEMS;

  // A message the user just sent brings the view back to the end, even when
  // they had scrolled up to read. A session that opens with history does not
  // count: the count is only compared within one session.
  let userCount = 0;
  for (const item of items) if (item.kind === "user") userCount++;
  const seenUsers = useRef<{ sessionId?: string; count: number }>({ count: 0 });
  useLayoutEffect(() => {
    const seen = seenUsers.current;
    if (seen.sessionId === sessionId && userCount > seen.count) followEnd();
    seenUsers.current = { sessionId, count: userCount };
  }, [sessionId, userCount, followEnd]);

  const pickOption = useCallback(
    (choice: string) => {
      const s = useStore.getState();
      const draft = s.panes.find((p) => p.id === paneId)?.draft ?? "";
      s.patchPane(paneId, { draft: (draft ? draft + " " : "") + choice });
      // The chosen option is in the box: the cursor follows it there.
      focusComposerAtEnd(paneId, { onlyIfAllowed: true });
    },
    [paneId],
  );

  if (!sessionId) {
    return (
      <div className="vs-scroll vs-empty" data-testid="empty-transcript">
        <div className="vs-empty-inner">
          <div className="vs-empty-icon" aria-hidden="true">✦</div>
          <div className="vs-empty-title">{CHAT_WORDS.noChatOpen}</div>
          <div className="vs-empty-sub">{noChatOpenHelp(simple)}</div>
          {showProviderPrompt({ providerType }) && <ProviderSetupPrompt />}
          <ul className="vs-empty-tips" data-testid="empty-tips">
            <li>
              <kbd>Enter</kbd> sends, <kbd>Shift</kbd>+<kbd>Enter</kbd> adds a line
            </li>
            {/* Simple view keeps the one tip a new user needs; the slash commands and the palette are for "Show all tools". */}
            {!simple && (
              <>
                <li>
                  <span className="mono">/model</span>, <span className="mono">/agent</span>, <span className="mono">/clear</span> work in the composer
                </li>
                <li>
                  <kbd>Ctrl</kbd>+<kbd>K</kbd> opens the command palette
                </li>
              </>
            )}
          </ul>
        </div>
      </div>
    );
  }

  // S1 onboarding: a fresh mock chat, or a send that failed on credentials /
  // provider set-up, offers Settings → Providers under the transcript.
  const providerPrompt = sessionProviderPrompt(items, providerType);
  // Only once the chat is loaded and idle: not while its turns are still being read or a reply is on its way.
  const starters = chat && !chat.streaming ? startersFor(items.length) : [];

  return (
    <div className="vs-transcript-wrap">
      {/* key: a new scroller per session, so each one starts at its own end.
          role="log": new messages are announced politely by screen readers;
          a reply still streaming is aria-busy, so it is read once complete. */}
      <div key={sessionId} ref={scrollRef} className="vs-scroll vs-transcript" data-testid="transcript" role="log" aria-label="Conversation">
        <div ref={contentRef} className="vs-transcript-col">
          {/* A new chat is not a blank pane: one line and a short list of starters (put in the box, not sent). */}
          {starters.length > 0 && (
            <div className="vs-chat-starters" data-testid="chat-starters">
              <p>{NEW_CHAT_LINE}</p>
              <ul>
                {starters.map((s) => (
                  <li key={s}>
                    <button type="button" className="vs-link" data-testid="chat-starter" onClick={() => pickOption(s)}>
                      {s}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {items.map((item, i) => {
            // Each item keeps its own key (uid) when items before it go away.
            const key = item.uid ?? `i${i}`;
            switch (item.kind) {
              case "user":
                return <UserMessage key={key} item={item} />;
              case "assistant":
                return <AssistantMessage key={key} item={item} theme={theme} onPick={pickOption} />;
              case "tool":
                return <ToolRow key={key} item={item} sessionId={sessionId} />;
              case "diff":
                return <DiffRow key={key} item={item} />;
              case "error": {
                // A repeat of the error just above adds nothing; show it once.
                const prev = items[i - 1];
                if (prev?.kind === "error" && prev.message === item.message) return null;
                return <ErrorRow key={key} item={item} paneId={paneId} />;
              }
            }
          })}
          {providerPrompt && <ProviderSetupPrompt />}
          {chat?.usage && (
            <div style={{ marginTop: 8 }}>
              <TokenCostBadge usage={chat.usage} />
            </div>
          )}
        </div>
      </div>
      {showJump && (
        <button type="button" className="vs-jump-latest" data-testid="jump-latest" onClick={jumpToLatest}>
          <span aria-hidden="true">↓</span> Jump to latest
        </button>
      )}
    </div>
  );
});
