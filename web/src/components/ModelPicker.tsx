/**
 * web/src/components/ModelPicker.tsx — the composer's one control for
 * provider and model (design 2026-12-11, D1-D12, mock 1).
 *
 * The chip names the provider, the model and its price, and says when the
 * list is loading, the CLI is signed out, or the chosen model is not offered
 * now (the pick is kept, never swapped). The panel has a search box over
 * every provider, a rail (Favourites, Recent, each provider with the state of
 * its list), the rows of the chosen view and a footer that makes the current
 * model the default for new chats. A list that failed says why in place, with
 * Retry, and the last good list stays. Lists are read again when the panel
 * opens (once a minute at most) and every MODEL_LIST_RETRY_MS while one is not
 * live. Keys: the cursor stays in the search box; Up / Down move, Enter picks,
 * Escape closes. The pure rules live in lib/model-picker.ts.
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { ArrowsClockwise, CaretDown, Check, Copy, MagnifyingGlass, Star } from "@phosphor-icons/react";
import { cliProviderLabel } from "@shared/cli-engines";
import { useStore, type Pane } from "../store";
import { Popover, type PopoverCloseReason } from "./Popover";
import { copyText } from "../lib/clipboard";
import {
  MODEL_LIST_MAX_AGE_MS,
  MODEL_LIST_RETRY_MS,
  buildPickerSections,
  costTier,
  formatAge,
  formatContext,
  formatMultiplier,
  isFavourite,
  listIsGood,
  listNeedsRetry,
  listNotice,
  listSummary,
  listTone,
  modelText,
  pickIsMissing,
  providerDisplayName,
  providerHue,
  providerInitial,
  type PickerRow,
  type PickerView,
  type ProviderModels,
} from "../lib/model-picker";

/** The mark before a provider's name: its first letter on a fixed tint. */
export function ProviderMark({ name, label }: { name: string; label: string }) {
  return (
    <span className="vs-provider-mark" data-hue={providerHue(name)} aria-hidden="true">
      {providerInitial(label)}
    </span>
  );
}

/** The credit badge: Kiro's rate relative to Auto, tinted cheaper / about the same / dearer. */
export function CreditBadge({ value }: { value: number }) {
  return (
    <span className="vs-credit" data-tier={costTier(value)} title={`${formatMultiplier(value)} the credit cost of Auto`}>
      {formatMultiplier(value)}
    </span>
  );
}

type ChipState = "ready" | "loading" | "missing" | "signed-out" | "error" | "fallback";

export function ModelPicker({
  pane,
  compact,
  open,
  onPressStart,
  onToggle,
  onClose,
  onPick,
  initialQuery,
  anchorRef,
}: {
  pane: Pane;
  compact: boolean;
  open: boolean;
  /** A press began on the chip (the composer tells a close-press from an open-press). */
  onPressStart: () => void;
  onToggle: () => void;
  onClose: (reason: PopoverCloseReason) => void;
  onPick: (provider: string, model: string) => void;
  /** Text the search box starts with (`/model <words>` that matched several models). */
  initialQuery?: string;
  anchorRef: RefObject<HTMLButtonElement | null>;
}) {
  const config = useStore((s) => s.config);
  const list = useStore((s) => (pane.provider ? s.modelLists[pane.provider] : undefined));
  const agentSpec = useStore((s) => s.agents.find((a) => a.name === pane.agent));
  const provider = pane.provider;
  const pc = provider ? config?.providers[provider] : undefined;
  const label = provider ? providerDisplayName(provider, pc) : "No provider";
  const model = list?.models.find((m) => m.id === pane.model);
  const missing = pickIsMissing(list, pane.model);
  // The agent's own model, when that is what this chat runs on (Kiro Crew decision 2026-11-30).
  const byAgent = Boolean(agentSpec?.model && agentSpec.model === pane.model && (!agentSpec.provider || agentSpec.provider === provider));
  const state: ChipState =
    !list || (list.status === undefined && list.loading) ? "loading"
      : list.status === "signed-out" ? "signed-out"
      : missing ? "missing"
      : list.status === "error" && !list.stale ? "error"
      : list.status === "fallback" ? "fallback"
      : "ready";
  const isDefaultRow = model?.isDefault === true;
  const text = missing
    ? `${pane.model} is not offered now`
    : isDefaultRow ? "default" : modelText(model, pane.model) || "Pick a model";
  const note =
    state === "signed-out" ? "sign in needed"
      : state === "error" ? "list failed"
      : state === "fallback" ? "default only"
      : state === "loading" ? "loading"
      : byAgent ? "set by agent"
      : undefined;
  const price = !missing && model?.creditMultiplier ? model.creditMultiplier : undefined;
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className="vs-chip-btn vs-model-chip"
        data-testid="model-picker"
        data-provider={provider ?? ""}
        data-model={pane.model ?? ""}
        data-state={state}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Model: ${label} / ${text}${price ? `, ${formatMultiplier(price)} credits` : ""}${note ? `, ${note}` : ""}. Change the model (Ctrl+/)`}
        title={`${label} / ${text}${note ? ` (${note})` : ""}. Change the model (Ctrl+/)`}
        onPointerDown={onPressStart}
        onClick={onToggle}
      >
        {state === "loading" ? <span className="vs-spinner" aria-hidden="true" /> : provider ? <ProviderMark name={provider} label={label} /> : null}
        {!compact && (
          <>
            <span className="vs-chip-provider">{label}</span>
            <span className="vs-chip-sep" aria-hidden="true">/</span>
          </>
        )}
        <span className="vs-chip-model">{text}</span>
        {price !== undefined && <CreditBadge value={price} />}
        {note && note !== "loading" && <span className="vs-chip-note" data-tone={state === "ready" ? undefined : state}>{note}</span>}
        <CaretDown className="vs-chip-caret" size={12} aria-hidden="true" />
      </button>
      <Popover
        open={open}
        onClose={onClose}
        anchor={anchorRef}
        label="Choose a model"
        sheetTitle="Model"
        testId="model-picker-panel"
        width={640}
        className="vs-model-popover"
      >
        <ModelPickerPanel pane={pane} initialQuery={initialQuery ?? ""} onPick={onPick} onClose={onClose} />
      </Popover>
    </>
  );
}

function ModelPickerPanel({
  pane,
  initialQuery,
  onPick,
  onClose,
}: {
  pane: Pane;
  initialQuery: string;
  onPick: (provider: string, model: string) => void;
  onClose: (reason: PopoverCloseReason) => void;
}) {
  const config = useStore((s) => s.config);
  const providers = useStore((s) => s.providers);
  const lists = useStore((s) => s.modelLists);
  const prefs = useStore((s) => s.pickerPrefs);
  const refreshModels = useStore((s) => s.refreshModels);
  const toggleFavouriteModel = useStore((s) => s.toggleFavouriteModel);
  const setDefaultModel = useStore((s) => s.setDefaultModel);
  const openSettingsAt = useStore((s) => s.openSettingsAt);
  const [query, setQuery] = useState(initialQuery);
  const [view, setView] = useState<PickerView>(() => ({ kind: "provider", provider: pane.provider ?? providers[0] ?? "" }));
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [active, setActive] = useState(-1);
  const [defaultNote, setDefaultNote] = useState<string | undefined>();
  const [copied, setCopied] = useState(false);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);

  const providerLists: ProviderModels[] = useMemo(
    () => providers.map((p) => ({ provider: p, label: providerDisplayName(p, config?.providers[p]), models: lists[p]?.models ?? [] })),
    [providers, lists, config],
  );
  const labelOf = (p: string) => providerLists.find((l) => l.provider === p)?.label ?? p;
  const selected = pane.provider && pane.model ? { provider: pane.provider, model: pane.model } : undefined;
  const typedTarget = view.kind === "provider" ? view.provider : pane.provider;
  const selectedMissing = pane.provider ? pickIsMissing(lists[pane.provider], pane.model) : false;
  const sections = useMemo(
    () => buildPickerSections({ lists: providerLists, view, query, prefs, expanded, selected, typedTarget, selectedMissing }),
    // selected is rebuilt each render from two strings; compare those.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [providerLists, view, query, prefs, expanded, selected?.provider, selected?.model, typedTarget, selectedMissing],
  );
  const rows = useMemo(() => sections.flatMap((s) => s.rows), [sections]);
  const rowId = (i: number) => `${listId}-opt-${i}`;

  // Opening reads every list over a minute old; the server answers a CLI's from its own cache.
  useEffect(() => {
    for (const p of useStore.getState().providers) void refreshModels(p, { maxAgeMs: MODEL_LIST_MAX_AGE_MS });
  }, [refreshModels]);
  // While open, a list that is not live is asked again (a sign-in finished in a terminal shows up here).
  useEffect(() => {
    const t = window.setInterval(() => {
      const s = useStore.getState();
      for (const p of s.providers) {
        const l = s.modelLists[p];
        if (l && !l.loading && listNeedsRetry(l)) void s.refreshModels(p);
      }
    }, MODEL_LIST_RETRY_MS);
    return () => window.clearInterval(t);
  }, []);

  // The highlighted row starts on the current pick (or the first match while searching).
  useEffect(() => {
    if (query.trim()) setActive(rows.length > 0 ? 0 : -1);
    else setActive(rows.findIndex((r) => r.provider === pane.provider && r.model === pane.model));
    // Only when what is listed changes, not on every hover.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, view, rows.length]);
  useEffect(() => {
    if (active < 0) return;
    document.getElementById(rowId(active))?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (rows.length === 0) return;
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (i < 0 ? (step === 1 ? 0 : rows.length - 1) : (i + step + rows.length) % rows.length));
      return;
    }
    if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") {
      const row = rows[active] ?? (rows.length === 1 ? rows[0] : undefined);
      if (!row) return;
      e.preventDefault();
      onPick(row.provider, row.model);
    }
  }

  const shownProvider = view.kind === "provider" ? view.provider : undefined;
  const shownList = shownProvider ? lists[shownProvider] : undefined;
  const notice = shownProvider && !query.trim() ? listNotice(shownList, labelOf(shownProvider)) : undefined;
  const isAppDefault = Boolean(selected && config && config.defaultProvider === selected.provider && config.defaultModel === selected.model);
  const searching = query.trim() !== "";

  return (
    <div className="vs-model-panel" onKeyDown={onKeyDown}>
      <div className="vs-model-search">
        <MagnifyingGlass size={15} aria-hidden="true" />
        <input
          data-autofocus
          data-testid="model-picker-search"
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 && rows[active] ? rowId(active) : undefined}
          aria-label="Search every provider's models"
          placeholder="Search every provider's models"
          value={query}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setQuery(e.target.value)}
        />
        <kbd>Ctrl+/</kbd>
      </div>
      <div className="vs-model-body">
        <nav className="vs-model-rail" aria-label="Model lists">
          <button type="button" className="vs-model-rail-item" data-testid="model-view-favourites" aria-current={view.kind === "favourites" && !searching ? "true" : undefined} onClick={() => { setQuery(""); setView({ kind: "favourites" }); }}>
            <Star size={14} weight="fill" className="vs-model-star-on" aria-hidden="true" />
            <span className="vs-model-rail-name">Favourites</span>
            <span className="vs-model-rail-count">{prefs.favourites.length}</span>
          </button>
          <button type="button" className="vs-model-rail-item" data-testid="model-view-recent" aria-current={view.kind === "recent" && !searching ? "true" : undefined} onClick={() => { setQuery(""); setView({ kind: "recent" }); }}>
            <ArrowsClockwise size={14} aria-hidden="true" />
            <span className="vs-model-rail-name">Recent</span>
            <span className="vs-model-rail-count">{prefs.recent.length}</span>
          </button>
          <div className="vs-model-rail-label">Providers</div>
          {providerLists.map((l) => {
            const st = lists[l.provider];
            return (
              <button
                key={l.provider}
                type="button"
                className="vs-model-rail-item vs-model-rail-provider"
                data-testid={`model-provider-${l.provider}`}
                data-tone={listTone(st)}
                aria-current={shownProvider === l.provider && !searching ? "true" : undefined}
                title={cliProviderLabel(l.provider, config?.providers[l.provider], config?.cliTools)}
                onClick={() => { setQuery(""); setView({ kind: "provider", provider: l.provider }); }}
              >
                <span className="vs-model-dot" data-tone={listTone(st)} aria-hidden="true" />
                <span className="vs-model-rail-name">{l.label}</span>
                <span className="vs-model-rail-sub">{listSummary(st)}</span>
              </button>
            );
          })}
          <button
            type="button"
            className="vs-model-rail-link"
            data-testid="model-manage-providers"
            onClick={() => {
              onClose("done");
              openSettingsAt("providers");
            }}
          >
            Manage providers...
          </button>
        </nav>
        <div className="vs-model-list" ref={listRef}>
          {shownProvider && !searching && (
            <div className="vs-model-list-head">
              <span className="vs-model-list-title">{labelOf(shownProvider)}</span>
              <span className="vs-model-list-age">
                {shownList?.loading ? "Reading..." : shownList?.fetchedAt ? `Updated ${formatAge(Date.now() - shownList.fetchedAt)}` : ""}
              </span>
              <button
                type="button"
                className="vs-icon-btn"
                data-testid="model-list-refresh"
                aria-label={`Read ${labelOf(shownProvider)}'s models again`}
                title="Read the list again"
                disabled={shownList?.loading}
                onClick={() => void refreshModels(shownProvider)}
              >
                <ArrowsClockwise size={14} aria-hidden="true" />
              </button>
            </div>
          )}
          {notice && shownProvider && (
            <div className="vs-model-notice" data-testid="model-list-status" data-tone={notice.tone} role="status">
              <strong>{notice.title}</strong>
              {notice.body && <span>{notice.body}</span>}
              <div className="vs-model-notice-actions">
                {notice.command && (
                  <button
                    type="button"
                    className="vs-btn-ghost vs-btn"
                    data-testid="model-list-copy"
                    onClick={() => void copyText(notice.command!).then((ok) => setCopied(ok))}
                  >
                    <Copy size={13} aria-hidden="true" /> {copied ? "Copied" : "Copy command"}
                  </button>
                )}
                <button type="button" className="vs-btn" data-testid="model-list-retry" disabled={shownList?.loading} onClick={() => void refreshModels(shownProvider)}>
                  {shownList?.loading ? "Retrying..." : "Retry"}
                </button>
              </div>
            </div>
          )}
          <div id={listId} role="listbox" aria-label="Models">
            {sections.map((sec) => (
              <div key={sec.key} className="vs-model-section" role="group" aria-label={sec.title}>
                {sec.title && (
                  <div className="vs-model-section-head">
                    <span>{sec.title}</span>
                    {sec.count !== undefined && <span>{sec.count === 1 ? "1 model" : `${sec.count} models`}</span>}
                  </div>
                )}
                {sec.rows.map((row) => {
                  const i = rows.indexOf(row);
                  return (
                    <ModelRowView
                      key={row.key}
                      row={row}
                      id={rowId(i)}
                      active={i === active}
                      current={row.provider === pane.provider && row.model === pane.model}
                      favourite={isFavourite(prefs, { provider: row.provider, model: row.model })}
                      showProvider={view.kind !== "provider" && !searching}
                      appDefault={Boolean(config && config.defaultProvider === row.provider && config.defaultModel === row.model)}
                      listGood={listIsGood(lists[row.provider])}
                      onHover={() => setActive(i)}
                      onPick={() => onPick(row.provider, row.model)}
                      onStar={() => toggleFavouriteModel(row.provider, row.model)}
                    />
                  );
                })}
                {sec.more && (
                  <button
                    type="button"
                    className="vs-model-more"
                    data-testid={`model-group-more-${sec.key}`}
                    onClick={() => setExpanded((cur) => new Set([...cur, sec.more!.key]))}
                  >
                    Show {sec.more.hidden} more {sec.more.title} {sec.more.hidden === 1 ? "model" : "models"}
                  </button>
                )}
              </div>
            ))}
          </div>
          <EmptyState
            searching={searching}
            view={view}
            hasRows={rows.length > 0}
            loading={Boolean(shownList?.loading)}
            listGood={listIsGood(shownList)}
            hasNotice={Boolean(notice)}
          />
        </div>
      </div>
      <div className="vs-model-footer">
        {selected && (
          isAppDefault ? (
            <span className="vs-model-footer-done" data-testid="model-is-default">
              <Check size={13} aria-hidden="true" /> Default for new chats
            </span>
          ) : (
            <button
              type="button"
              className="vs-model-rail-link"
              data-testid="model-set-default"
              onClick={() => {
                setDefaultNote("Saving...");
                void setDefaultModel(selected.provider, selected.model).then(
                  () => setDefaultNote(undefined),
                  (e: unknown) => setDefaultNote(`Could not save: ${e instanceof Error ? e.message : String(e)}`),
                );
              }}
            >
              Use {modelText(lists[selected.provider]?.models.find((m) => m.id === selected.model), selected.model)} for new chats
            </button>
          )
        )}
        {defaultNote && <span className="vs-model-footer-note" role="status">{defaultNote}</span>}
        <span className="vs-model-keys">Arrows, Enter, Esc</span>
      </div>
    </div>
  );
}

function EmptyState({ searching, view, hasRows, loading, listGood, hasNotice }: { searching: boolean; view: PickerView; hasRows: boolean; loading: boolean; listGood: boolean; hasNotice: boolean }) {
  if (hasRows) return null;
  let text: string | undefined;
  if (searching) text = "No models match. Type a model id to use one that is not listed.";
  else if (view.kind === "favourites") text = "Star a model to keep it here.";
  else if (view.kind === "recent") text = "Models you pick show here.";
  else if (loading) text = "Loading models...";
  else if (listGood) text = "No models are available for this provider.";
  else if (!hasNotice) text = "Not loaded yet.";
  if (!text) return null;
  return <div className="vs-model-empty" data-testid={loading && !searching ? "model-list-loading" : "model-list-empty"}>{text}</div>;
}

function ModelRowView({
  row,
  id,
  active,
  current,
  favourite,
  showProvider,
  appDefault,
  listGood,
  onHover,
  onPick,
  onStar,
}: {
  row: PickerRow;
  id: string;
  active: boolean;
  current: boolean;
  favourite: boolean;
  showProvider: boolean;
  appDefault: boolean;
  listGood: boolean;
  onHover: () => void;
  onPick: () => void;
  onStar: () => void;
}) {
  const m = row.m;
  const name = row.typed
    ? `Use "${row.model}" on ${row.providerLabel}`
    : m?.isDefault ? `${row.providerLabel} default` : modelText(m, row.model);
  const sub = row.typed
    ? "A model id this provider's list does not carry; sent as typed."
    : m?.isDefault ? `${row.providerLabel} picks its own model` : showProvider ? row.providerLabel : m?.description;
  const gone = !row.typed && !m && listGood;
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      aria-current={current ? "true" : undefined}
      data-active={active ? "true" : undefined}
      data-current={current ? "true" : undefined}
      data-testid={row.typed ? "model-use-typed" : `model-option-${row.provider}-${row.model}`}
      className="vs-model-row"
      onMouseMove={onHover}
      onClick={onPick}
    >
      <div className="vs-model-row-main">
        <span className="vs-model-row-name">{name}</span>
        {sub && <span className="vs-model-row-sub">{sub}</span>}
      </div>
      <div className="vs-model-row-tags">
        {current && <Check className="vs-model-check" size={15} aria-label="Current model" />}
        {appDefault && !m?.isDefault && <span className="vs-model-tag">Default</span>}
        {gone && <span className="vs-model-tag" data-tone="warn">not offered now</span>}
        {m?.contextWindow !== undefined && <span className="vs-model-ctx" title="Context window">{formatContext(m.contextWindow)}</span>}
        {m?.creditMultiplier !== undefined && <CreditBadge value={m.creditMultiplier} />}
        {!row.typed && (
          <button
            type="button"
            className="vs-model-star"
            data-testid={`model-fav-${row.provider}-${row.model}`}
            aria-pressed={favourite}
            aria-label={favourite ? `Remove ${name} from favourites` : `Add ${name} to favourites`}
            title={favourite ? "Remove from favourites" : "Add to favourites"}
            onClick={(e) => {
              e.stopPropagation();
              onStar();
            }}
          >
            <Star size={14} weight={favourite ? "fill" : "regular"} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
