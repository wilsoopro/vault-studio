/**
 * web/src/components/Composer.tsx — the message composer for one pane.
 *
 * Model picker design (2026-12-11): the message and its controls are one box.
 * Under the text sit the Agent, Model (provider and model in one) and
 * Approval chips, each opening its menu (AgentPicker, ModelPicker,
 * ApprovalPicker; one open at a time), then the attach, optimiser, retry and
 * send/stop buttons. With 2 or 4 panes the chips get shorter instead of
 * folding away. Keyboard: Enter sends, Shift+Enter newlines,
 * Ctrl+Shift+Enter optimises, Ctrl+/ opens the model picker. Slash commands
 * (/model /agent /yolo /clear /fork /optimize, and overhaul W3-H's /remember
 * /correct /pin into Memory) are handled before a normal send; /model uses the
 * picker's search.
 *
 * Wave 4 (#7): preset chips from <home>/presets.json (global + this pane's
 * agent) sit above the message box. A chip only FILLS the draft; the user
 * still presses Send, and the turn follows the pane's approval mode.
 *
 * Overhaul W1-A: a compact "This month $X / $Y" chip from the usage budget
 * sits at the end of the toolbar (hidden when the budget is off).
 *
 * Chat window UX: Enter never sends while this chat's reply is still running
 * (the server allows one run per session) or while an IME is composing; the
 * text stays in the box, with a note in the first case. The box grows with
 * its text up to a cap, then scrolls inside. Each store value is read through
 * its own selector, so a streamed chunk in another chat re-renders nothing here.
 *
 * Up / Down on the first / last line recall the messages sent in this chat
 * (lib/prompt-history.ts); PageUp / PageDown scroll the chat when the box has
 * nothing to scroll. Opening a chat with a click puts the cursor here
 * (lib/composer-focus.ts). The box's text is this chat's draft, kept per chat
 * and across reloads (lib/drafts.ts, store.ts).
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ApprovalMode, BudgetStatus, DeckPreset } from "@shared/types";
import { pickModelForProvider } from "@shared/model-select";
import { useStore, type Pane } from "../store";
import { AgentPicker } from "./AgentPicker";
import { ApprovalPicker } from "./ApprovalPicker";
import { ModelPicker } from "./ModelPicker";
import type { PopoverCloseReason } from "./Popover";
import { agentFit, agentForProvider } from "../lib/agent-fit";
import { providerDisplayName, resolveModelQuery } from "../lib/model-picker";
import { api } from "../api/client";
import { presetsForAgent } from "../lib/wave4";
import { budgetChipLabel, createThrottledLoader } from "../lib/budget-chip";
import { showBudgetPrompt } from "../lib/onboarding";
import { BudgetPromptLink } from "./OnboardingPrompts";
import { isMemorySlash, memorySlashDone, parseMemorySlash } from "../lib/memory-slash";
import { caretAtHistoryEdge, promptHistory, stepPromptHistory, type RecallPosition } from "../lib/prompt-history";
import { composerMayTakeFocus, focusInputAtEnd } from "../lib/composer-focus";
import { TRANSCRIPT_PAGE_EVENT } from "../lib/transcript-follow";
import { imageFilesFrom, MAX_CHAT_IMAGES, prepareChatImage, type ChatImage } from "../lib/chat-images";
import { Paperclip } from "@phosphor-icons/react";
import { composerHint } from "../lib/chat-words";
import { useShowAllTools } from "../lib/rail-mode";

/** The composer's menus; one is open at a time. */
type ComposerMenu = "agent" | "model" | "approval";

/** Shown when Enter is pressed while this chat's reply is still running. */
const BUSY_NOTE = "A reply is still running. Your message is kept here: send it when the reply finishes, or press Stop first.";

/**
 * The one-line note above the message box. busy: the "reply still running"
 * note, cleared when the run ends. agent: about the agent and the provider,
 * cleared by the next model or agent pick.
 */
interface ComposerNote {
  ok: boolean;
  text: string;
  busy?: true;
  agent?: true;
}

/** Presets are shared by every pane; read once per page load. */
let presetsCache: Promise<DeckPreset[]> | undefined;
function loadPresets(): Promise<DeckPreset[]> {
  presetsCache ??= api.listPresets().then((r) => r.presets).catch(() => []);
  return presetsCache;
}

/**
 * Overhaul W1-A: the month's budget status, shared by every pane and read at
 * most once a minute (a finished turn asks for a refresh; see lib/budget-chip).
 */
const budgetLoader = createThrottledLoader<BudgetStatus>({ fetch: () => api.getBudget(), minIntervalMs: 60_000 });

/** "This month $X / $Y", hidden when the budget is off (then the S1 "Set a monthly budget" prompt, until dismissed). */
function BudgetChip({ streaming }: { streaming: boolean }) {
  const [st, setSt] = useState<BudgetStatus | undefined>(() => budgetLoader.current());
  const wasStreaming = useRef(streaming);
  useEffect(() => {
    const off = budgetLoader.subscribe(setSt);
    budgetLoader.refresh();
    return off;
  }, []);
  // A turn just finished (`done`/`error` cleared streaming): its spend is in the ledger now.
  useEffect(() => {
    if (wasStreaming.current && !streaming) budgetLoader.refresh();
    wasStreaming.current = streaming;
  }, [streaming]);
  const label = budgetChipLabel(st);
  // S1 onboarding: while the budget is off, the chip's place offers to set one
  // (until dismissed in this browser).
  const promptDismissed = useStore((s) => s.budgetPromptDismissed);
  // vs-anim: hidden while the setup wizard is open (its Cost step asks instead).
  const setupOpen = useStore((s) => s.setupOpen);
  if (!label) {
    return showBudgetPrompt(st?.mode, promptDismissed, setupOpen) ? <BudgetPromptLink testid="composer-budget-prompt" /> : null;
  }
  return (
    <span className="vs-chip vs-budget-chip" data-testid="composer-budget-chip" data-tone={label.tone} title={label.title}>
      {label.text}
    </span>
  );
}

/**
 * Grow the message box with its text up to its CSS max-height, then let it
 * scroll inside. Height goes to "auto" first so the box can shrink as well.
 */
function fitTextarea(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = "auto";
  const cs = window.getComputedStyle(el);
  const border = (Number.parseFloat(cs.borderTopWidth) || 0) + (Number.parseFloat(cs.borderBottomWidth) || 0);
  const max = Number.parseFloat(cs.maxHeight); // NaN for "none"
  const wanted = el.scrollHeight + border;
  const capped = Number.isFinite(max) && wanted > max;
  el.style.height = `${capped ? max : wanted}px`;
  el.style.overflowY = capped ? "auto" : "hidden";
}

export function Composer({ pane }: { pane: Pane }) {
  const config = useStore((s) => s.config);
  const agents = useStore((s) => s.agents);
  const modelsByProvider = useStore((s) => s.modelsByProvider);
  const lastUsed = useStore((s) => (pane.provider ? s.pickerPrefs.lastUsed[pane.provider] : undefined));
  const yoloActive = useStore((s) => s.yolo.active);
  const patchPane = useStore((s) => s.patchPane);
  const selectModel = useStore((s) => s.selectModel);
  const pickAgent = useStore((s) => s.pickAgent);
  const send = useStore((s) => s.send);
  const stop = useStore((s) => s.stop);
  const retryLast = useStore((s) => s.retryLast);
  const optimizeDraft = useStore((s) => s.optimizeDraft);
  const activateYolo = useStore((s) => s.activateYolo);
  const stopYolo = useStore((s) => s.stopYolo);
  const newSession = useStore((s) => s.newSession);
  const forkSession = useStore((s) => s.forkSession);
  const streaming = useStore((s) => (pane.sessionId ? Boolean(s.chats[pane.sessionId]?.streaming) : false));
  // Retry needs something to send again: a message sent in this chat, or one
  // the server refused (kept on its error card). A boolean, so a streamed
  // chunk re-renders nothing here.
  const canRetry = useStore((s) => {
    const items = pane.sessionId ? s.chats[pane.sessionId]?.items : undefined;
    if (!items) return false;
    const last = items[items.length - 1];
    return (last?.kind === "error" && Boolean(last.unsent)) || items.some((i) => i.kind === "user");
  });
  // With 2 or 4 panes the chips get shorter (icons for agent and approval); nothing folds away.
  const compact = useStore((s) => s.layout > 1);
  const simple = !useShowAllTools();
  // The one composer menu open now (model, agent or approval), and the search a `/model` opened it with.
  const [menu, setMenu] = useState<ComposerMenu | null>(null);
  const [modelQuery, setModelQuery] = useState("");
  // The chip whose press began while its own menu was open (see toggleMenu).
  const chipPressedOpen = useRef<ComposerMenu | null>(null);
  const modelChip = useRef<HTMLButtonElement>(null);
  const agentChip = useRef<HTMLButtonElement>(null);
  const approvalChip = useRef<HTMLButtonElement>(null);
  const [presets, setPresets] = useState<DeckPreset[]>([]);
  const [note, setNote] = useState<ComposerNote | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Up / Down recall: the sent message the box shows (null: the user's own text).
  const recall = useRef<RecallPosition | null>(null);
  // Pictures pasted, dropped or attached for the next message (lib/chat-images.ts).
  const [images, setImages] = useState<ChatImage[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  async function addImages(files: File[]) {
    if (files.length === 0) return;
    const room = MAX_CHAT_IMAGES - images.length;
    if (room <= 0) {
      setNote({ ok: false, text: `At most ${MAX_CHAT_IMAGES} images per message.` });
      return;
    }
    const added: ChatImage[] = [];
    for (const f of files.slice(0, room)) {
      try {
        added.push(await prepareChatImage(f));
      } catch (e) {
        setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
      }
    }
    if (files.length > room) setNote({ ok: false, text: `At most ${MAX_CHAT_IMAGES} images per message.` });
    if (added.length > 0) setImages((cur) => [...cur, ...added]);
  }
  function removeImage(i: number) {
    setImages((cur) => {
      const gone = cur[i];
      if (gone) URL.revokeObjectURL(gone.preview);
      return cur.filter((_, k) => k !== i);
    });
  }

  // A chat opened in the active pane (a tab, a session row, + New chat,
  // /clear, /fork) puts the cursor in its box when that is welcome (see
  // lib/composer-focus.ts). A pane that mounts already showing a chat is not
  // an "open", so focus stays where it is.
  const shownSession = useRef(pane.sessionId);
  useEffect(() => {
    if (shownSession.current === pane.sessionId) return;
    shownSession.current = pane.sessionId;
    recall.current = null;
    const el = inputRef.current;
    if (!pane.sessionId || !el || useStore.getState().activePaneId !== pane.id) return;
    if (composerMayTakeFocus(el)) focusInputAtEnd(el);
  }, [pane.sessionId, pane.id]);
  useEffect(() => {
    let live = true;
    void loadPresets().then((p) => {
      if (live) setPresets(p);
    });
    return () => {
      live = false;
    };
  }, []);
  const chips = presetsForAgent(presets, pane.agent);
  const locked = useStore((s) => (pane.sessionId ? s.sessions.find((m) => m.id === pane.sessionId)?.locked === true : false));
  const setView = useStore((s) => s.setView);

  // The reply finished: a "still running" note no longer applies.
  useEffect(() => {
    if (!streaming) setNote((n) => (n?.busy ? null : n));
  }, [streaming]);

  // The box follows its text (typing, a preset chip, an optimised prompt, a
  // restored draft), and re-measures when its width changes (layout switch).
  useLayoutEffect(() => {
    fitTextarea(inputRef.current);
  }, [pane.draft, compact, locked]);
  useEffect(() => {
    const el = inputRef.current;
    if (!el || typeof ResizeObserver !== "function") return;
    let width = el.clientWidth;
    let frame = 0;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      // Resized on the next frame, not inside the observer: changing the box's
      // height here would resize the chat above it mid-delivery ("ResizeObserver
      // loop completed with undelivered notifications").
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fitTextarea(el));
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, [locked]);

  // An agent CLI (Kiro, Claude, Antigravity, Codex) runs its own tools, so the
  // server refuses an agent that limits tools there. The agent menu greys such
  // agents and a model pick says when it moved the chat to "cli"; this keeps a
  // chat opened with older settings sendable (lib/agent-fit.ts).
  useEffect(() => {
    const next = agentForProvider(agents, pane.provider ? config?.providers[pane.provider] : undefined, pane.agent);
    if (next !== pane.agent) patchPane(pane.id, { agent: next });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pane.provider, pane.agent, agents.length, config]);

  // D2 / model picker D11: when a pane has no model yet, preselect the model
  // last picked on this provider, else the saved default for the default
  // provider, else the provider's own default row, else its first model. This
  // fires on first mount and again when the list arrives, so the box is never blank.
  useEffect(() => {
    if (!pane.provider || pane.model) return;
    const picked = pickModelForProvider(
      pane.provider,
      config?.defaultProvider,
      config?.defaultModel,
      modelsByProvider[pane.provider],
      lastUsed,
    );
    if (picked) patchPane(pane.id, { model: picked });
  }, [pane.provider, pane.model, pane.id, config?.defaultProvider, config?.defaultModel, modelsByProvider, lastUsed, patchPane]);

  // One menu at a time. A press on the open menu's own chip closes it: the
  // browser's light dismiss already closed the panel when that press ended,
  // so the click that follows must not open it again. Whether the press
  // began on the chip of an open menu is noted on pointerdown.
  function noteChipPress(which: ComposerMenu) {
    chipPressedOpen.current = menu === which ? which : null;
  }
  function toggleMenu(which: ComposerMenu) {
    const pressedOpen = chipPressedOpen.current === which;
    chipPressedOpen.current = null;
    if (menu === which || pressedOpen) {
      setMenu(null);
      return;
    }
    if (which === "model") setModelQuery("");
    setMenu(which);
  }
  function closeMenu(which: ComposerMenu, reason: PopoverCloseReason | "pick") {
    setMenu((cur) => (cur === which ? null : cur));
    if (reason === "dismiss") return;
    // A key or a pick puts the cursor back in the box; an outside click goes
    // where it was aimed. Not on a touch screen (it would open the keyboard)
    // and not under a dialog (Manage providers opens Settings).
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el && composerMayTakeFocus(el)) el.focus();
    });
  }
  function pickModel(provider: string, model: string) {
    const { agentSwitched, agentBlocked } = selectModel(pane.id, provider, model);
    closeMenu("model", "pick");
    const label = providerDisplayName(provider, config?.providers[provider]);
    if (agentSwitched) setNote({ ok: true, agent: true, text: `Agent changed to ${agentSwitched}: ${label} runs its own tools.` });
    else if (agentBlocked) setNote({ ok: false, agent: true, text: `${agentBlocked} cannot run on ${label}, which runs its own tools. Add the cli agent from the agent menu.` });
    else setNote((n) => (n?.agent ? null : n));
  }
  function choosePickedAgent(name: string) {
    pickAgent(pane.id, name);
    closeMenu("agent", "pick");
    setNote((n) => (n?.agent ? null : n));
  }
  function openModelSearch(query: string) {
    setModelQuery(query);
    setMenu("model");
  }

  async function runSlash(raw: string): Promise<boolean> {
    const [cmd, ...rest] = raw.slice(1).split(/\s+/);
    const arg = rest.join(" ").trim();
    // Overhaul W3-H: /remember /correct /pin save to Memory, never to the model.
    if (cmd && isMemorySlash(cmd)) {
      const parsed = parseMemorySlash(cmd, arg);
      if ("error" in parsed) {
        setNote({ ok: false, text: parsed.error });
        return true;
      }
      try {
        await api.addMemory({ text: parsed.text, kind: parsed.kind, pinned: parsed.pinned });
        setNote({ ok: true, text: memorySlashDone(cmd) });
        patchPane(pane.id, { draft: "" });
      } catch (e) {
        setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
      }
      return true;
    }
    // A command that ran leaves an empty box, so it is never kept as a draft.
    switch (cmd) {
      case "model": {
        // D16: the picker's own search. One match is picked, several open the
        // picker on them, none says so; no words opens the picker.
        patchPane(pane.id, { draft: "" });
        if (!arg) {
          openModelSearch("");
          return true;
        }
        const state = useStore.getState();
        const lists = state.providers.map((p) => ({ provider: p, label: providerDisplayName(p, config?.providers[p]), models: state.modelLists[p]?.models ?? [] }));
        const found = resolveModelQuery(lists, pane.provider, arg);
        if (found.kind === "pick") pickModel(found.provider, found.model);
        else if (found.kind === "several") openModelSearch(arg);
        else setNote({ ok: false, text: `No model matches "${arg}". To use a model id no list carries, type it in the model picker (Ctrl+/).` });
        return true;
      }
      case "agent": {
        patchPane(pane.id, { draft: "" });
        if (!arg) {
          setMenu("agent");
          return true;
        }
        const spec = agents.find((a) => a.name.toLowerCase() === arg.toLowerCase());
        if (!spec) {
          setNote({ ok: false, text: `No agent is called "${arg}".` });
          return true;
        }
        const pc = pane.provider ? config?.providers[pane.provider] : undefined;
        const fit = agentFit(spec, pc, pane.provider ? providerDisplayName(pane.provider, pc) : "This AI service");
        if (!fit.ok && !spec.provider) setNote({ ok: false, text: `${spec.name} cannot run here: ${fit.reason}` });
        else pickAgent(pane.id, spec.name);
        return true;
      }
      case "yolo": {
        const mins = Number(arg) || config?.yolo.defaultDuration || 30;
        await activateYolo(mins * 60);
        patchPane(pane.id, { draft: "" });
        return true;
      }
      case "clear":
        // Emptied first: the box's text would otherwise stay as the old chat's draft.
        patchPane(pane.id, { draft: "" });
        await newSession(pane.id);
        return true;
      case "fork":
        if (pane.sessionId) {
          patchPane(pane.id, { draft: "" });
          await forkSession(pane.sessionId);
        }
        return true;
      case "optimize":
        if (arg) patchPane(pane.id, { draft: arg });
        await optimizeDraft(pane.id);
        return true;
      default:
        return false;
    }
  }

  async function onSend() {
    const text = pane.draft;
    if (!text.trim() && images.length === 0) return;
    setNote(null);
    if (text.trim().startsWith("/")) {
      const handled = await runSlash(text.trim());
      if (handled) return;
    }
    // The server runs one reply per session at a time and refuses a second
    // (409): keep the text rather than lose it to the refusal. The text is
    // for the chat the pane is opening, if it is switching, else the one shown.
    const boxChat = pane.opening ?? pane.sessionId;
    if (boxChat && useStore.getState().chats[boxChat]?.streaming) {
      setNote({ ok: false, text: BUSY_NOTE, busy: true });
      return;
    }
    try {
      const sentImages = images;
      const outcome = await send(pane.id, text, sentImages.map(({ mediaType, data }) => ({ mediaType, data })));
      // The pictures stay attached unless the message went: a refused send keeps them with the text.
      if (outcome === "sent" && sentImages.length > 0) {
        for (const im of sentImages) URL.revokeObjectURL(im.preview);
        setImages((cur) => cur.filter((im) => !sentImages.includes(im)));
      }
      if (outcome === "busy") setNote({ ok: false, text: BUSY_NOTE, busy: true });
    } catch (e) {
      // Only starting a new chat can throw here; the text is back in the box.
      setNote({ ok: false, text: `Could not start a new chat: ${e instanceof Error ? e.message : String(e)}` });
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    // An IME is composing (Japanese, Chinese or Korean input, some dictation):
    // its Enter picks a candidate and must never send.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const plain = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
    if (plain && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      const el = e.currentTarget;
      const direction = e.key === "ArrowUp" ? "back" : "forward";
      if (!caretAtHistoryEdge(el.value, el.selectionStart, el.selectionEnd, direction)) return;
      // Read at key time, so the box does not re-render on every streamed chunk.
      const items = pane.sessionId ? (useStore.getState().chats[pane.sessionId]?.items ?? []) : [];
      const step = stepPromptHistory({ direction, entries: promptHistory(items), position: recall.current, current: pane.draft });
      if (!step) return;
      e.preventDefault();
      recall.current = step.position;
      patchPane(pane.id, { draft: step.text });
      // The cursor goes to the end of the recalled message once it is in the box.
      requestAnimationFrame(() => {
        const end = el.value.length;
        el.setSelectionRange(end, end);
      });
      return;
    }
    if (plain && (e.key === "PageUp" || e.key === "PageDown")) {
      const el = e.currentTarget;
      const up = e.key === "PageUp";
      // A long message scrolls inside the box first; then the keys page the chat.
      const boxCanScroll = up ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1;
      const transcript = el.closest("[data-pane-id]")?.querySelector('[data-testid="transcript"]');
      if (boxCanScroll || !transcript) return;
      e.preventDefault();
      transcript.dispatchEvent(new CustomEvent(TRANSCRIPT_PAGE_EVENT, { detail: { direction: up ? -1 : 1 } }));
      return;
    }
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && e.shiftKey) {
      e.preventDefault();
      void optimizeDraft(pane.id);
      return;
    }
    // D6: Ctrl+/ (Cmd+/) opens the model picker from the box.
    if (e.key === "/" && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      toggleMenu("model");
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void onSend();
    }
  }

  // Any mode but YOLO ends a running YOLO grant (it is one app-wide timer).
  function chooseApproval(mode: ApprovalMode) {
    if (yoloActive) void stopYolo();
    patchPane(pane.id, { approvalMode: mode });
    closeMenu("approval", "pick");
  }
  function startYolo(minutes: number) {
    void activateYolo(minutes * 60);
    closeMenu("approval", "pick");
  }

  // Wave 2 review (MAJOR 1): a Morning brief run is a locked record. The
  // server refuses to continue it (409), so the composer says so instead.
  if (locked) {
    return (
      <div className="vs-composer vs-composer-locked" data-testid="composer-locked" role="note">
        <span>This is a Morning brief run record. It cannot be continued; open the brief to read and send drafts.</span>
        <button type="button" className="vs-btn" onClick={() => setView("brief")}>Open the brief</button>
        <button type="button" className="vs-btn-ghost vs-btn" onClick={() => void newSession(pane.id)}>New chat</button>
      </div>
    );
  }

  return (
    <div className={compact ? "vs-composer vs-composer-compact" : "vs-composer"}>
      {chips.length > 0 && (
        <div className="vs-preset-chips" role="group" aria-label="Preset prompts" data-testid="preset-chips">
          {chips.map((p) => (
            <button
              key={p.id}
              type="button"
              className="vs-preset-chip"
              data-testid={`preset-${p.id}`}
              title={p.prompt}
              onClick={() => {
                patchPane(pane.id, { draft: p.prompt });
                // The preset is in the box: the cursor follows it there.
                requestAnimationFrame(() => {
                  const el = inputRef.current;
                  if (el && composerMayTakeFocus(el)) focusInputAtEnd(el);
                });
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}

      {/* One line above the box: a note on the last action, and the budget (D1). */}
      <div className="vs-composer-above">
        {note && (
          <div
            className="vs-composer-note"
            data-testid="composer-slash-note"
            data-busy={note.busy ? "true" : undefined}
            data-ok={note.ok ? "true" : undefined}
            role="status"
          >
            {note.text}
          </div>
        )}
        <BudgetChip streaming={streaming} />
      </div>

      {images.length > 0 && (
        <div className="vs-composer-images" data-testid="composer-images">
          {images.map((im, i) => (
            <div key={im.preview} className="vs-composer-image">
              <img src={im.preview} alt={`Attached image ${i + 1}`} />
              <button type="button" aria-label={`Remove image ${i + 1}`} onClick={() => removeImage(i)}>
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      {/* D1: the message and its controls are one box: the text on top, then
          the Agent, Model and Approval chips on the left and the actions on
          the right. */}
      <div className="vs-composer-box" data-testid="composer-box">
        <textarea
          ref={inputRef}
          onPaste={(e) => {
            const files = imageFilesFrom(e.clipboardData);
            if (files.length > 0) {
              e.preventDefault();
              void addImages(files);
            }
          }}
          onDragOver={(e) => {
            if (Array.from(e.dataTransfer.types).includes("Files")) e.preventDefault();
          }}
          onDrop={(e) => {
            const files = imageFilesFrom(e.dataTransfer);
            if (files.length > 0) {
              e.preventDefault();
              void addImages(files);
            }
          }}
          className="vs-textarea"
          aria-label="Message"
          data-testid="composer-input"
          rows={compact ? 1 : 2}
          placeholder={composerHint({ simple, compact })}
          value={pane.draft}
          onChange={(e) => patchPane(pane.id, { draft: e.target.value })}
          onKeyDown={onKeyDown}
        />
        <div className="vs-composer-footer">
          <div className="vs-composer-chips" data-testid="composer-chips">
            <AgentPicker
              pane={pane}
              compact={compact}
              open={menu === "agent"}
              onPressStart={() => noteChipPress("agent")}
              onToggle={() => toggleMenu("agent")}
              onClose={(reason) => closeMenu("agent", reason)}
              onPick={choosePickedAgent}
              anchorRef={agentChip}
            />
            <ModelPicker
              pane={pane}
              compact={compact}
              open={menu === "model"}
              onPressStart={() => noteChipPress("model")}
              onToggle={() => toggleMenu("model")}
              onClose={(reason) => closeMenu("model", reason)}
              onPick={pickModel}
              initialQuery={modelQuery}
              anchorRef={modelChip}
            />
            <ApprovalPicker
              pane={pane}
              compact={compact}
              open={menu === "approval"}
              onPressStart={() => noteChipPress("approval")}
              onToggle={() => toggleMenu("approval")}
              onClose={(reason) => closeMenu("approval", reason)}
              onChoose={chooseApproval}
              onYolo={startYolo}
              anchorRef={approvalChip}
            />
          </div>
          <div className="vs-composer-actions">
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              multiple
              hidden
              onChange={(e) => {
                void addImages(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
            <button
              type="button"
              className="vs-btn-ghost vs-btn vs-icon-action"
              data-testid="attach-image-button"
              aria-label="Attach image"
              title="Attach image (or paste or drop one into the message box)"
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="vs-btn-ghost vs-btn vs-icon-action"
              data-testid="optimize-button"
              aria-label="Optimise prompt"
              title="Optimise prompt (Ctrl+Shift+Enter)"
              onClick={() => void optimizeDraft(pane.id)}
            >
              ✦
            </button>
            <button
              type="button"
              className="vs-btn-ghost vs-btn vs-icon-action"
              data-testid="retry-button"
              aria-label="Retry last"
              title={streaming ? "A reply is still running" : canRetry ? "Retry last message" : "Nothing to retry yet"}
              disabled={streaming || !canRetry}
              onClick={() => void retryLast(pane.id)}
            >
              ↻
            </button>
            {/* A mouse press on Send or Stop leaves focus in the message box (no
                blur, no keyboard closing on a phone); a keyboard press puts it
                back there, since Send turns into Stop under the user's focus. */}
            {streaming ? (
              <button
                type="button"
                className="vs-btn-danger vs-btn"
                data-testid="stop-button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  if (e.detail === 0) inputRef.current?.focus();
                  stop(pane.id);
                }}
              >
                Stop
              </button>
            ) : (
              <button
                type="button"
                className="vs-btn"
                data-testid="send-button"
                disabled={!pane.draft.trim() && images.length === 0}
                title={pane.draft.trim() || images.length > 0 ? "Send (Enter)" : "Type a message to send"}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  if (e.detail === 0) inputRef.current?.focus();
                  void onSend();
                }}
              >
                Send
                {/* Chat window keys: the key that sends, shown on the key. Hidden
                    from assistive tech (the name stays "Send"), in split panes
                    and on touch screens (styles.css .vs-key-hint). */}
                <kbd className="vs-key-hint" aria-hidden="true">
                  ⏎
                </kbd>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
