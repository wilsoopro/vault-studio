/**
 * web/src/components/AgentPicker.tsx — the composer's agent chip and menu
 * (design 2026-12-11, D13, mock 2). Each row shows the agent's description,
 * its tools and any model it pins. An agent that cannot run on the chat's
 * provider (an agent CLI runs its own tools, so an agent that limits tools is
 * refused there) is greyed with the reason instead of being picked and
 * swapped back. "Manage agents..." opens the agent editor in Settings.
 */
import { useMemo, useState, type KeyboardEvent, type RefObject } from "react";
import { CaretDown, Check, MagnifyingGlass, Robot } from "@phosphor-icons/react";
import type { AgentSpec } from "@shared/types";
import { useStore, type Pane } from "../store";
import { Popover, type PopoverCloseReason } from "./Popover";
import { agentFit, toolsLabel } from "../lib/agent-fit";
import { CLI_AGENT_SPEC } from "../lib/cli-agent";
import { providerDisplayName } from "../lib/model-picker";

export function AgentPicker({
  pane,
  compact,
  open,
  onPressStart,
  onToggle,
  onClose,
  onPick,
  anchorRef,
}: {
  pane: Pane;
  compact: boolean;
  open: boolean;
  /** A press began on the chip (the composer tells a close-press from an open-press). */
  onPressStart: () => void;
  onToggle: () => void;
  onClose: (reason: PopoverCloseReason) => void;
  onPick: (agent: string) => void;
  anchorRef: RefObject<HTMLButtonElement | null>;
}) {
  const name = pane.agent ?? "agent";
  // An agent that cannot run on this chat's provider is shown amber, with the reason as its tooltip.
  const spec = useStore((s) => s.agents.find((a) => a.name === pane.agent));
  const pc = useStore((s) => (pane.provider ? s.config?.providers[pane.provider] : undefined));
  const fit = spec && pane.provider ? agentFit(spec, pc, providerDisplayName(pane.provider, pc)) : { ok: true as const };
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className="vs-chip-btn vs-agent-chip"
        data-testid="agent-picker"
        data-value={pane.agent ?? ""}
        data-state={fit.ok ? undefined : "blocked"}
        data-compact={compact ? "true" : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Agent: ${name}${fit.ok ? "" : `, cannot run here: ${fit.reason}`}. Change the agent`}
        title={fit.ok ? `Agent: ${name}` : `${name} cannot run here: ${fit.reason}`}
        onPointerDown={onPressStart}
        onClick={onToggle}
      >
        <Robot size={15} aria-hidden="true" />
        {!compact && <span className="vs-chip-agent">{name}</span>}
        <CaretDown className="vs-chip-caret" size={12} aria-hidden="true" />
      </button>
      <Popover open={open} onClose={onClose} anchor={anchorRef} label="Choose an agent" sheetTitle="Agent" testId="agent-picker-panel" width={400}>
        <AgentPanel pane={pane} onPick={onPick} onClose={onClose} />
      </Popover>
    </>
  );
}

function AgentPanel({ pane, onPick, onClose }: { pane: Pane; onPick: (agent: string) => void; onClose: (reason: PopoverCloseReason) => void }) {
  const agents = useStore((s) => s.agents);
  const config = useStore((s) => s.config);
  const openSettingsAt = useStore((s) => s.openSettingsAt);
  const saveAgent = useStore((s) => s.saveAgent);
  const [filter, setFilter] = useState("");
  const [adding, setAdding] = useState<string | undefined>();
  const [active, setActive] = useState(-1);
  const pc = pane.provider ? config?.providers[pane.provider] : undefined;
  const providerLabel = pane.provider ? providerDisplayName(pane.provider, pc) : "This AI";
  // An agent that names its own provider is judged on that one: picking it moves the chat there.
  const fitOf = (a: AgentSpec) => {
    const ownPc = a.provider ? config?.providers[a.provider] : undefined;
    return ownPc ? agentFit(a, ownPc, providerDisplayName(a.provider!, ownPc)) : agentFit(a, pc, providerLabel);
  };
  const shown = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    return agents.filter((a) => words.every((w) => `${a.name} ${a.description}`.toLowerCase().includes(w)));
  }, [agents, filter]);
  const fits = shown.filter((a) => fitOf(a).ok);
  const blocked = shown.filter((a) => !fitOf(a).ok);
  const pickable = fits;

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (pickable.length === 0) return;
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (i < 0 ? (step === 1 ? 0 : pickable.length - 1) : (i + step + pickable.length) % pickable.length));
    } else if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") {
      const a = pickable[active] ?? (pickable.length === 1 ? pickable[0] : undefined);
      if (!a) return;
      e.preventDefault();
      onPick(a.name);
    }
  }

  const row = (a: AgentSpec, i: number, ok: boolean, reason?: string) => (
    <div
      key={a.name}
      role="option"
      aria-selected={ok && i === active}
      aria-disabled={ok ? undefined : "true"}
      aria-current={a.name === pane.agent ? "true" : undefined}
      data-active={ok && i === active ? "true" : undefined}
      data-current={a.name === pane.agent ? "true" : undefined}
      data-testid={`agent-option-${a.name}`}
      className="vs-agent-row"
      title={reason}
      onMouseMove={() => ok && setActive(i)}
      onClick={() => ok && onPick(a.name)}
    >
      <div className="vs-agent-row-top">
        <span className="vs-agent-row-name">{a.name}</span>
        <span className="vs-agent-row-tools">{toolsLabel(a, a.provider ? config?.providers[a.provider] : pc)}</span>
        {a.name === pane.agent && <Check size={14} className="vs-model-check" aria-label="Current agent" />}
      </div>
      {a.description && <div className="vs-agent-row-desc">{a.description}</div>}
      {(a.provider || a.model) && (
        <div className="vs-agent-row-desc">
          Runs on {a.provider ? providerDisplayName(a.provider, config?.providers[a.provider]) : "this chat's AI"}
          {a.model ? ` with ${a.model}` : ""}
        </div>
      )}
    </div>
  );

  return (
    <div className="vs-agent-panel" onKeyDown={onKeyDown}>
      <div className="vs-model-search">
        <MagnifyingGlass size={15} aria-hidden="true" />
        <input
          data-autofocus
          data-testid="agent-picker-filter"
          type="text"
          aria-label="Filter agents"
          placeholder="Filter agents"
          value={filter}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setFilter(e.target.value);
            setActive(0);
          }}
        />
      </div>
      <div className="vs-agent-list" role="listbox" aria-label="Agents">
        {fits.map((a, i) => row(a, i, true))}
        {fits.length === 0 && blocked.length > 0 && !filter && (
          // No agent can run on this CLI yet: the unrestricted "cli" agent is one press away.
          <div className="vs-model-notice" data-tone="warn" role="status">
            <strong>No agent here can run on {providerLabel}.</strong>
            <span>Add the cli agent: it has no tool limits, so {providerLabel} uses its own tools and asks its own permissions.</span>
            <div className="vs-model-notice-actions">
              <button
                type="button"
                className="vs-btn"
                data-testid="agent-add-cli"
                disabled={adding === "saving"}
                onClick={() => {
                  setAdding("saving");
                  void saveAgent(CLI_AGENT_SPEC).then(
                    () => onPick(CLI_AGENT_SPEC.name),
                    (e: unknown) => setAdding(`Could not add it: ${e instanceof Error ? e.message : String(e)}`),
                  );
                }}
              >
                {adding === "saving" ? "Adding..." : "Add the cli agent"}
              </button>
            </div>
            {adding && adding !== "saving" && <span>{adding}</span>}
          </div>
        )}
        {blocked.length > 0 && (
          <div className="vs-agent-blocked" role="group" aria-label={`Need an AI service with a key`}>
            <div className="vs-model-section-head"><span>Need an AI service with a key</span></div>
            <div className="vs-agent-blocked-note">{providerLabel} runs its own tools, so these agents cannot run here.</div>
            {blocked.map((a, i) => row(a, i, false, (fitOf(a) as { reason: string }).reason))}
          </div>
        )}
        {shown.length === 0 && <div className="vs-model-empty">No agent matches.</div>}
      </div>
      <div className="vs-model-footer">
        <button
          type="button"
          className="vs-model-rail-link"
          data-testid="agent-manage"
          onClick={() => {
            onClose("done");
            openSettingsAt("agents");
          }}
        >
          Manage agents...
        </button>
      </div>
    </div>
  );
}
