/**
 * web/src/components/AgentAccess.tsx — the two "what may it use?" questions
 * of the agent form (Settings > Agents), answered by picking, not typing:
 *
 *   built-in tools   All tools / Read only / Choose... (a tick list)
 *   connected apps   None / All my apps / Choose... (the user's own apps)
 *
 * Stateless views (rendered in node by the tests); the agent form owns the
 * state. The typed list stays under a closed fold, "Type the names instead",
 * and an id no tick box stands for is kept and named there.
 * The rules are in lib/agent-access.ts.
 */
import {
  TOOL_GROUPS,
  keptAppIds,
  keptToolIds,
  parseIds,
  tickedGroups,
  toggleApp,
  toggleGroup,
  idsText,
  type AppsMode,
  type ToolsMode,
} from "../lib/agent-access";

const TOOL_MODES: readonly { id: ToolsMode; label: string }[] = [
  { id: "all", label: "All tools" },
  { id: "read", label: "Read only" },
  { id: "choose", label: "Choose..." },
];
const APP_MODES: readonly { id: AppsMode; label: string }[] = [
  { id: "none", label: "None" },
  { id: "all", label: "All my apps" },
  { id: "choose", label: "Choose..." },
];

/** One connected app, by the name the user gave it. */
export interface AppChoice {
  id: string;
  name: string;
}

function ModeRadios<M extends string>(props: { name: string; modes: readonly { id: M; label: string }[]; value: M; testid: string; onPick: (m: M) => void }) {
  return (
    <div className="vs-access-modes">
      {props.modes.map((m) => (
        <label key={m.id}>
          <input type="radio" name={props.name} checked={props.value === m.id} data-testid={`${props.testid}-mode-${m.id}`} onChange={() => props.onPick(m.id)} /> {m.label}
        </label>
      ))}
    </div>
  );
}

export interface ToolsChoiceProps {
  mode: ToolsMode;
  /** The list as typed (the stored ids, joined with commas). */
  text: string;
  onMode: (m: ToolsMode) => void;
  onText: (text: string) => void;
}

export function ToolsChoiceView(props: ToolsChoiceProps) {
  const ids = parseIds(props.text);
  const ticked = tickedGroups(ids);
  const kept = props.mode === "choose" ? keptToolIds(ids) : [];
  return (
    <fieldset className="vs-access" data-testid="agent-tools-choice">
      <legend>Which built-in tools may it use?</legend>
      <div data-help className="vs-access-help">Tools are what it can do, like reading files.</div>
      <ModeRadios name="agent-tools-mode" modes={TOOL_MODES} value={props.mode} testid="agent-tools" onPick={props.onMode} />
      {props.mode === "choose" && (
        <ul className="vs-access-list" data-testid="agent-tools-list">
          {TOOL_GROUPS.map((g) => (
            <li key={g.id}>
              <label>
                <input type="checkbox" checked={ticked.includes(g.id)} data-testid={`agent-tool-${g.id}`} aria-describedby={`agent-tool-${g.id}-help`} onChange={(e) => props.onText(idsText(toggleGroup(ids, g.id, e.target.checked)))} /> {g.name}
              </label>
              <div data-help className="vs-access-help vs-access-item-help" id={`agent-tool-${g.id}-help`}>{g.help}</div>
            </li>
          ))}
        </ul>
      )}
      <details className="vs-access-fold" data-testid="agent-tools-fold">
        <summary>Type the names instead</summary>
        <label htmlFor="agent-tools-input" className="vs-access-help">Tool names, with commas between them</label>
        <input id="agent-tools-input" className="vs-input mono" data-testid="agent-tools" placeholder="e.g. read_file, write_file" value={props.text} onChange={(e) => props.onText(e.target.value)} />
        {kept.length > 0 && <div className="vs-access-help" data-testid="agent-tools-kept">Also allowed, kept as typed: <span className="mono">{kept.join(", ")}</span></div>}
      </details>
    </fieldset>
  );
}

export interface AppsChoiceProps {
  mode: AppsMode;
  /** The list as typed (the stored ids, joined with commas). */
  text: string;
  /** The user's connected apps; undefined while they are being read. */
  apps: readonly AppChoice[] | undefined;
  onMode: (m: AppsMode) => void;
  onText: (text: string) => void;
}

export function AppsChoiceView(props: AppsChoiceProps) {
  const ids = parseIds(props.text);
  const kept = props.mode === "choose" ? keptAppIds(ids, (props.apps ?? []).map((a) => a.id)) : [];
  return (
    <fieldset className="vs-access" data-testid="agent-apps-choice">
      <legend>Which connected apps may it use?</legend>
      <div data-help className="vs-access-help">Apps are things you connected, like your mail.</div>
      <ModeRadios name="agent-apps-mode" modes={APP_MODES} value={props.mode} testid="agent-apps" onPick={props.onMode} />
      {props.mode === "choose" &&
        (props.apps === undefined ? (
          <p className="vs-access-help" role="status">Loading your apps…</p>
        ) : props.apps.length === 0 ? (
          <p className="vs-access-help" data-testid="agent-apps-empty">You have no connected apps yet. Add one under Apps.</p>
        ) : (
          <ul className="vs-access-list" data-testid="agent-apps-list">
            {props.apps.map((a) => (
              <li key={a.id}>
                <label>
                  <input type="checkbox" checked={ids.includes(a.id)} data-testid={`agent-app-${a.id}`} onChange={(e) => props.onText(idsText(toggleApp(ids, a.id, e.target.checked)))} /> {a.name}
                </label>
              </li>
            ))}
          </ul>
        ))}
      <details className="vs-access-fold" data-testid="agent-apps-fold">
        <summary>Type the names instead</summary>
        <label htmlFor="agent-mcp-input" className="vs-access-help">App IDs, with commas between them</label>
        <input id="agent-mcp-input" className="vs-input mono" data-testid="agent-mcp" placeholder="e.g. ms365-outlook" value={props.text} onChange={(e) => props.onText(e.target.value)} />
        {kept.length > 0 && <div className="vs-access-help" data-testid="agent-apps-kept">Also allowed, not in your apps now: <span className="mono">{kept.join(", ")}</span></div>}
      </details>
    </fieldset>
  );
}
