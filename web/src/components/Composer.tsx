/**
 * web/src/components/Composer.tsx — the message composer for one pane.
 *
 * Carries the provider/model/agent pickers, the four-segment approval-mode
 * picker (with a YOLO duration confirm), the optimiser Sparkle button, and the
 * send/stop/retry controls. Keyboard: Enter sends, Shift+Enter newlines,
 * Ctrl+Shift+Enter optimises. Slash commands (/model /agent /yolo /clear /fork
 * /optimize, and overhaul W3-H's /remember /correct /pin into Memory) are
 * handled before a normal send.
 *
 * Wave 4 (#7): preset chips from <home>/presets.json (global + this pane's
 * agent) sit above the message box. A chip only FILLS the draft; the user
 * still presses Send, and the turn follows the pane's approval mode.
 *
 * Overhaul W1-A: a compact "This month $X / $Y" chip from the usage budget
 * sits at the end of the toolbar (hidden when the budget is off).
 */
import { useEffect, useRef, useState } from "react";
import type { ApprovalMode, BudgetStatus, DeckPreset } from "@shared/types";
import { pickModelForProvider } from "@shared/model-select";
import { cliProviderLabel } from "@shared/cli-engines";
import { useStore, type Pane } from "../store";
import { api } from "../api/client";
import { presetsForAgent } from "../lib/wave4";
import { budgetChipLabel, createThrottledLoader } from "../lib/budget-chip";
import { showBudgetPrompt } from "../lib/onboarding";
import { BudgetPromptLink } from "./OnboardingPrompts";
import { isMemorySlash, memorySlashDone, parseMemorySlash } from "../lib/memory-slash";
import { imageFilesFrom, MAX_CHAT_IMAGES, prepareChatImage, type ChatImage } from "../lib/chat-images";

const APPROVAL_MODES: ApprovalMode[] = ["ask", "trust-reads", "trust", "yolo"];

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

export function Composer({ pane }: { pane: Pane }) {
  const {
    config,
    agents,
    providers,
    modelsByProvider,
    chats,
    yolo,
    patchPane,
    loadModels,
    send,
    stop,
    retryLast,
    optimizeDraft,
    activateYolo,
    stopYolo,
    newSession,
    forkSession,
  } = useStore();
  const [yoloConfirm, setYoloConfirm] = useState(false);
  // With 2 or 4 panes the pickers fold into one summary line (click to change).
  const compact = useStore((s) => s.layout > 1);
  const [pickersOpen, setPickersOpen] = useState(false);
  const [presets, setPresets] = useState<DeckPreset[]>([]);
  const [slashNote, setSlashNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [images, setImages] = useState<ChatImage[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  async function addImages(files: File[]) {
    if (files.length === 0) return;
    const room = MAX_CHAT_IMAGES - images.length;
    if (room <= 0) {
      setSlashNote({ ok: false, text: `At most ${MAX_CHAT_IMAGES} images per message.` });
      return;
    }
    const added: ChatImage[] = [];
    for (const f of files.slice(0, room)) {
      try {
        added.push(await prepareChatImage(f));
      } catch (e) {
        setSlashNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
      }
    }
    if (files.length > room) setSlashNote({ ok: false, text: `At most ${MAX_CHAT_IMAGES} images per message.` });
    if (added.length > 0) setImages((cur) => [...cur, ...added]);
  }
  function removeImage(i: number) {
    setImages((cur) => {
      const gone = cur[i];
      if (gone) URL.revokeObjectURL(gone.preview);
      return cur.filter((_, k) => k !== i);
    });
  }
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
  const streaming = pane.sessionId ? Boolean(chats[pane.sessionId]?.streaming) : false;
  const models = pane.provider ? (modelsByProvider[pane.provider] ?? []) : [];
  const durations = config?.yolo.durations ?? [15, 30, 60];
  // D2: is the pane's current model present in the fetched list? When it is not
  // (list not loaded yet, or an id the list does not carry) we still render it
  // as a selected option below so the select never blanks to "Pick a model…".
  const modelInList = pane.model ? models.some((m) => m.id === pane.model) : false;

  // An agent CLI (Kiro, Claude, Antigravity, Codex) runs its own tools, so the server
  // refuses an agent that restricts tools. Switch to the unrestricted "cli"
  // agent when one exists, so a CLI chat works without a manual change.
  const isCliProvider = (p: string | undefined) => (p ? config?.providers[p]?.type === "cli" : false);
  const cliAgent = agents.find((a) => a.name === "cli" && a.tools === undefined && (a.mcpServers === undefined || a.mcpServers.includes("*")));
  const agentFor = (provider: string | undefined, current: string | undefined): string | undefined => {
    if (!isCliProvider(provider) || !cliAgent) return current;
    const spec = agents.find((a) => a.name === current);
    const restricts = !spec || spec.tools !== undefined || (spec.mcpServers !== undefined && !spec.mcpServers.includes("*"));
    return restricts ? cliAgent.name : current;
  };
  useEffect(() => {
    const next = agentFor(pane.provider, pane.agent);
    if (next !== pane.agent) patchPane(pane.id, { agent: next });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pane.provider, pane.agent, agents.length, config]);
  const modelLabel = pane.model ? (models.find((m) => m.id === pane.model)?.label ?? pane.model) : isCliProvider(pane.provider) ? "default model" : "pick a model";

  // D2: when a pane has no model yet, preselect the provider's default (the
  // saved default for the default provider, else the first listed model once
  // the list loads). This fires on first mount and again when the model list
  // arrives, so the selection survives list load and provider switches.
  useEffect(() => {
    if (!pane.provider || pane.model) return;
    const picked = pickModelForProvider(
      pane.provider,
      config?.defaultProvider,
      config?.defaultModel,
      modelsByProvider[pane.provider],
    );
    if (picked) patchPane(pane.id, { model: picked });
  }, [pane.provider, pane.model, pane.id, config?.defaultProvider, config?.defaultModel, modelsByProvider, patchPane]);

  async function runSlash(raw: string): Promise<boolean> {
    const [cmd, ...rest] = raw.slice(1).split(/\s+/);
    const arg = rest.join(" ").trim();
    // Overhaul W3-H: /remember /correct /pin save to Memory, never to the model.
    if (cmd && isMemorySlash(cmd)) {
      const parsed = parseMemorySlash(cmd, arg);
      if ("error" in parsed) {
        setSlashNote({ ok: false, text: parsed.error });
        return true;
      }
      try {
        await api.addMemory({ text: parsed.text, kind: parsed.kind, pinned: parsed.pinned });
        setSlashNote({ ok: true, text: memorySlashDone(cmd) });
        patchPane(pane.id, { draft: "" });
      } catch (e) {
        setSlashNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
      }
      return true;
    }
    switch (cmd) {
      case "model":
        if (arg) patchPane(pane.id, { model: arg });
        return true;
      case "agent":
        if (arg) patchPane(pane.id, { agent: arg });
        return true;
      case "yolo": {
        const mins = Number(arg) || config?.yolo.defaultDuration || 30;
        await activateYolo(mins * 60);
        patchPane(pane.id, { draft: "" });
        return true;
      }
      case "clear":
        await newSession(pane.id);
        return true;
      case "fork":
        if (pane.sessionId) await forkSession(pane.sessionId);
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
    setSlashNote(null);
    if (text.trim().startsWith("/")) {
      const handled = await runSlash(text.trim());
      if (handled) return;
    }
    const pics = images.map(({ mediaType, data }) => ({ mediaType, data }));
    if (pics.length > 0) {
      for (const im of images) URL.revokeObjectURL(im.preview);
      setImages([]);
    }
    await send(pane.id, text, pics);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && e.shiftKey) {
      e.preventDefault();
      void optimizeDraft(pane.id);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void onSend();
    }
  }

  function chooseApproval(mode: ApprovalMode) {
    if (mode === "yolo") {
      setYoloConfirm(true);
      return;
    }
    if (yolo.active) void stopYolo();
    patchPane(pane.id, { approvalMode: mode });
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
      {compact && (
        <button
          type="button"
          className="vs-composer-summary"
          data-testid="composer-summary"
          aria-expanded={pickersOpen}
          title="Change agent, provider, model or approval"
          onClick={() => setPickersOpen((o) => !o)}
        >
          <span className="mono">{pane.agent ?? "agent"}</span>
          <span aria-hidden="true">·</span>
          <span>{pane.provider ?? "provider"}</span>
          <span aria-hidden="true">·</span>
          <span className="vs-composer-summary-model">{modelLabel}</span>
          <span aria-hidden="true">·</span>
          <span data-mode={pane.approvalMode}>{pane.approvalMode}</span>
          <span aria-hidden="true">{pickersOpen ? "▴" : "▾"}</span>
        </button>
      )}
      {/* ui-themes: Agent / Provider / Model as labelled fields in one tidy
          row (wraps on narrow panes), then the approval-mode group. Each
          <label> wraps its select; the aria-labels stay for existing tests. */}
      <div className="vs-composer-toolbar" hidden={compact && !pickersOpen}>
        <label className="vs-field">
          <span className="vs-field-label">Agent</span>
          <select
            className="vs-select"
            aria-label="Agent"
            data-testid="agent-picker"
            value={pane.agent ?? ""}
            onChange={(e) => patchPane(pane.id, { agent: e.target.value })}
          >
            {agents.map((a) => (
              <option key={a.name} value={a.name}>{a.name}</option>
            ))}
          </select>
        </label>

        <label className="vs-field">
          <span className="vs-field-label">Provider</span>
          <select
            className="vs-select"
            aria-label="Provider"
            data-testid="provider-picker"
            value={pane.provider ?? ""}
            onChange={(e) => {
              const provider = e.target.value;
              // D2: preselect this provider's default (the saved default when it
              // is the default provider) else its first model once loaded, rather
              // than clearing to "Pick a model…".
              const nextModel = pickModelForProvider(
                provider,
                config?.defaultProvider,
                config?.defaultModel,
                modelsByProvider[provider],
              );
              const agent = agentFor(provider, pane.agent);
              patchPane(pane.id, { provider, model: nextModel, ...(agent !== pane.agent ? { agent } : {}) });
              void loadModels(provider);
            }}
          >
            {providers.map((p) => (
              <option key={p} value={p}>{cliProviderLabel(p, config?.providers[p], config?.cliTools)}</option>
            ))}
          </select>
        </label>

        <label className="vs-field vs-field-grow">
          <span className="vs-field-label">Model</span>
          <select
            className="vs-select"
            aria-label="Model"
            data-testid="model-picker"
            value={pane.model ?? ""}
            onChange={(e) => patchPane(pane.id, { model: e.target.value || undefined })}
          >
            <option value="">Pick a model…</option>
            {/* D2: show the current selection even if the list hasn't loaded it
                yet (or doesn't carry the id), so the default never blanks. */}
            {pane.model && !modelInList && <option value={pane.model}>{pane.model}</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>{m.label ?? m.id}</option>
            ))}
          </select>
        </label>

        <div className="vs-field">
          <span className="vs-field-label" aria-hidden="true">Approval</span>
          {/* data-mode lets styles.css paint "yolo" in the warning colour at
              all times (and fill it when active), so it never looks routine. */}
          <div className="vs-seg vs-mode-seg" role="group" aria-label="Approval mode" data-testid="approval-mode">
            {APPROVAL_MODES.map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={pane.approvalMode === m}
                data-testid={`approval-${m}`}
                data-mode={m}
                title={m === "yolo" ? "Auto-approve every tool for a limited time (denylist still blocks)" : undefined}
                onClick={() => chooseApproval(m)}
              >
                {m === "yolo" ? "⚡ yolo" : m}
              </button>
            ))}
          </div>
        </div>
        <BudgetChip streaming={streaming} />
      </div>

      {yoloConfirm && (
        <div className="vs-card vs-yolo-confirm" data-testid="yolo-confirm">
          <div style={{ marginBottom: 6 }}>Auto-approve ALL tools for how long? (denylist still blocks)</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {durations.map((d) => (
              <button
                key={d}
                type="button"
                className="vs-btn"
                data-testid={`yolo-${d}`}
                onClick={() => {
                  void activateYolo(d * 60);
                  setYoloConfirm(false);
                }}
              >
                {d} min
              </button>
            ))}
            <button type="button" className="vs-btn-ghost vs-btn" onClick={() => setYoloConfirm(false)}>Cancel</button>
          </div>
        </div>
      )}

      {chips.length > 0 && (
        <div className="vs-preset-chips" role="group" aria-label="Preset prompts" data-testid="preset-chips">
          {chips.map((p) => (
            <button
              key={p.id}
              type="button"
              className="vs-preset-chip"
              data-testid={`preset-${p.id}`}
              title={p.prompt}
              onClick={() => patchPane(pane.id, { draft: p.prompt })}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}

      {slashNote && (
        <div data-testid="composer-slash-note" role="status" style={{ fontSize: 12, margin: "2px 0 4px", color: slashNote.ok ? "var(--text-dim)" : "var(--danger)" }}>
          {slashNote.text}
        </div>
      )}

      {images.length > 0 && (
        <div data-testid="composer-images" style={{ display: "flex", gap: 6, flexWrap: "wrap", margin: "2px 0 6px" }}>
          {images.map((im, i) => (
            <div key={im.preview} style={{ position: "relative" }}>
              <img src={im.preview} alt={`Attached image ${i + 1}`} style={{ height: 56, maxWidth: 96, objectFit: "cover", borderRadius: 6, border: "1px solid var(--border)" }} />
              <button
                type="button"
                aria-label={`Remove image ${i + 1}`}
                onClick={() => removeImage(i)}
                style={{ position: "absolute", top: -6, right: -6, width: 18, height: 18, borderRadius: 9, border: "none", cursor: "pointer", background: "var(--danger)", color: "#fff", fontSize: 11, lineHeight: "18px", padding: 0 }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="vs-composer-row">
        <textarea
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
          placeholder={compact ? "Message… (Enter to send)" : "Message… (Enter to send, Shift+Enter for newline, Ctrl+Shift+Enter to optimise)"}
          value={pane.draft}
          onChange={(e) => patchPane(pane.id, { draft: e.target.value })}
          onKeyDown={onKeyDown}
        />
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
            className="vs-btn-ghost vs-btn"
            data-testid="attach-image-button"
            aria-label="Attach image"
            title="Attach image (or paste / drop one into the message box)"
            onClick={() => fileInput.current?.click()}
          >
            📎
          </button>
          <button
            type="button"
            className="vs-btn-ghost vs-btn"
            data-testid="optimize-button"
            aria-label="Optimise prompt"
            title="Optimise prompt (Ctrl+Shift+Enter)"
            onClick={() => void optimizeDraft(pane.id)}
          >
            ✦
          </button>
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="retry-button" aria-label="Retry last" title="Retry last message" onClick={() => void retryLast(pane.id)}>
            ↻
          </button>
          {streaming ? (
            <button type="button" className="vs-btn-danger vs-btn" data-testid="stop-button" onClick={() => stop(pane.id)}>Stop</button>
          ) : (
            <button type="button" className="vs-btn" data-testid="send-button" onClick={() => void onSend()}>Send</button>
          )}
        </div>
      </div>
    </div>
  );
}
