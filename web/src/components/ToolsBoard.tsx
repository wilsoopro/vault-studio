/**
 * web/src/components/ToolsBoard.tsx — Settings > Tools & connections: one
 * board with every tool Studio can use, its status from real checks, and
 * the next step (Install / Sign in / Set up).
 *
 * What it never does: install anything, run a login, or ask for a password,
 * token or key. Install and Sign in only SHOW the official command (Copy) and
 * the vendor's page; the user runs it in their own terminal on the Studio
 * host. "Set up" hands the target to the host page (Settings scrolls to the
 * existing editor; Connections switches tab), so every editor and saved
 * setting stays exactly where and how it was.
 */
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, ArrowsClockwise } from "@phosphor-icons/react";
import type { CliStatus, McpServerPublic } from "@shared/types";
import { AWS_CLI_INSTALL, CLI_INSTALL, CLI_LOGIN_STEPS, NPM_REGISTRY_NOTE } from "@shared/cli-engines";
import { api, type AwsStatus } from "../api/client";
import { useStore } from "../store";
import { checkClis, onCliStatus } from "../lib/cli-status";
import { useToolFacts } from "../lib/tool-facts";
import { CLI_TILES, PLAIN_GROUPS, extraTiles, apiProviderTile, bedrockTile, cliTile, mcpTile, plainName, plainStatus, rowAction, type ProviderTests, type ToolTarget, type ToolTile } from "../lib/tool-board";
import { CommandLine, StatusLabel } from "./CommandLine";

export interface ToolsBoardProps {
  /** Run the checks when the board opens (Settings: yes; Connections: on click, as before). */
  autoCheck: boolean;
  onOpen: (target: ToolTarget) => void;
  /**
   * "grid" (Settings): a tile per tool with its facts and every button.
   * "list" (Connections): one row per tool — name, one help line, a plain
   * status word and ONE button (the next step). Same checks, same targets.
   */
  layout?: "grid" | "list";
}

function Docs({ href, children }: { href: string; children: string }) {
  return <a className="vs-source-link" href={href} target="_blank" rel="noopener noreferrer">{children}<ArrowUpRight size={14} aria-hidden="true" /></a>;
}

export function InstallHelp({ tile }: { tile: ToolTile }) {
  if (tile.install === "aws") {
    return <div className="vs-tool-help" data-testid={`tool-install-help-${tile.id}`}>
      <p>{AWS_CLI_INSTALL.note}</p>
      <Docs href={AWS_CLI_INSTALL.docs}>Official install page</Docs>
    </div>;
  }
  if (tile.target.kind !== "cli") return null;
  const info = CLI_INSTALL[tile.target.id];
  return <div className="vs-tool-help" data-testid={`tool-install-help-${tile.id}`}>
    {info.cmd && <CommandLine command={info.cmd} />}
    <p>{info.note}</p>
    {info.cmd?.startsWith("npm ") && <p className="vs-tool-help-dim">{NPM_REGISTRY_NOTE}</p>}
    <Docs href={info.docs}>Official install page</Docs>
    <p className="vs-tool-help-dim">Run it in your own terminal, on the machine and user that run Studio. Then press Check all.</p>
  </div>;
}

export function SignInHelp({ tile }: { tile: ToolTile }) {
  if (!tile.signIn) return null;
  return <div className="vs-tool-help" data-testid={`tool-signin-help-${tile.id}`}>
    <ol className="vs-tool-steps">
      {CLI_LOGIN_STEPS[tile.signIn].map((s) => <li key={s.cmd}><CommandLine command={s.cmd} /><p>{s.note}</p></li>)}
    </ol>
    <p className="vs-tool-help-dim">Studio never sees or stores this login. Press Check all when you are done.</p>
  </div>;
}

function Tile({ tile, onOpen }: { tile: ToolTile; onOpen: (t: ToolTarget) => void }) {
  const [open, setOpen] = useState<"install" | "signin" | undefined>();
  const toggle = (k: "install" | "signin") => setOpen((o) => (o === k ? undefined : k));
  return <li className="vs-tool-tile" data-testid={`tool-tile-${tile.id}`}>
    <div className="vs-tool-tile-head">
      <strong>{tile.name}</strong>
      <StatusLabel state={tile.status} />
    </div>
    <p className="vs-tool-blurb">{tile.blurb}</p>
    {tile.facts.length > 0 && <p className="vs-tool-facts" data-testid={`tool-facts-${tile.id}`}>{tile.facts.join(" · ")}</p>}
    <div className="vs-tool-actions">
      {tile.install && <button type="button" className="vs-btn vs-btn-ghost" aria-expanded={open === "install"} data-testid={`tool-install-${tile.id}`} onClick={() => toggle("install")}>Install</button>}
      {tile.signIn && <button type="button" className="vs-btn vs-btn-ghost" aria-expanded={open === "signin"} data-testid={`tool-signin-${tile.id}`} onClick={() => toggle("signin")}>Sign in</button>}
      <button type="button" className="vs-btn vs-btn-ghost" data-testid={`tool-open-${tile.id}`} onClick={() => onOpen(tile.target)}>{tile.target.kind === "userscripts" ? "Open" : "Set up"}</button>
      {tile.extra && <button type="button" className="vs-btn vs-btn-ghost" data-testid={`tool-extra-${tile.id}`} onClick={() => onOpen(tile.extra!.target)}>{tile.extra.label}</button>}
    </div>
    {open === "install" && <InstallHelp tile={tile} />}
    {open === "signin" && <SignInHelp tile={tile} />}
  </li>;
}

/** A Connections row: name, one help line, status, one button. No facts line, so no raw provider ids. */
export function Row({ tile, onOpen }: { tile: ToolTile; onOpen: (t: ToolTarget) => void }) {
  const [open, setOpen] = useState(false);
  const action = rowAction(tile);
  return <li className="vs-tool-row" data-testid={`tool-tile-${tile.id}`}>
    <div className="vs-tool-row-main">
      <div className="vs-tool-row-text">
        <strong>{plainName(tile.name)}</strong>
        <p className="vs-tool-blurb">{tile.blurb}</p>
      </div>
      <StatusLabel state={plainStatus(tile.status)} />
      {action.kind === "open" ? (
        <button type="button" className="vs-btn vs-btn-ghost" data-testid={`tool-open-${tile.id}`} onClick={() => onOpen(tile.target)}>{action.label}</button>
      ) : (
        <button type="button" className="vs-btn vs-btn-ghost" aria-expanded={open} data-testid={`tool-${action.kind}-${tile.id}`} onClick={() => setOpen((o) => !o)}>{action.label}</button>
      )}
    </div>
    {open && action.kind === "install" && <InstallHelp tile={tile} />}
    {open && action.kind === "signin" && <SignInHelp tile={tile} />}
  </li>;
}

function Group({ title, tiles, onOpen, layout }: { title: string; tiles: ToolTile[]; onOpen: (t: ToolTarget) => void; layout: "grid" | "list" }) {
  return <div className="vs-tool-group">
    <h4>{title}</h4>
    {layout === "list"
      ? <ul className="vs-tool-list">{tiles.map((t) => <Row key={t.id} tile={t} onOpen={onOpen} />)}</ul>
      : <ul className="vs-tool-grid">{tiles.map((t) => <Tile key={t.id} tile={t} onOpen={onOpen} />)}</ul>}
  </div>;
}

export function ToolsBoard({ autoCheck, onOpen, layout = "grid" }: ToolsBoardProps) {
  const config = useStore((s) => s.config);
  const { siteDecoder } = useToolFacts();
  const [clis, setClis] = useState<CliStatus[]>();
  const [aws, setAws] = useState<AwsStatus>();
  const [mcp, setMcp] = useState<McpServerPublic[]>();
  const [tests, setTests] = useState<ProviderTests>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ cli?: boolean; aws?: boolean; mcp?: boolean }>({});
  const [checkedAt, setCheckedAt] = useState<string>();
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    const off = onCliStatus((list) => { if (live.current) setClis(list); });
    return () => { live.current = false; off(); };
  }, []);

  // Opening the board runs only local checks; model lists (network, AWS/API
  // calls) load only when the user presses Check all.
  async function checkAll(withProviders: boolean) {
    setBusy(true);
    setFailed({});
    const providerNames = withProviders ? Object.entries(config?.providers ?? {}).filter(([, p]) => p.type === "bedrock" || p.type === "anthropic" || p.type === "openai-compatible").map(([n]) => n) : [];
    const [c, a, m, ...t] = await Promise.allSettled([
      checkClis(),
      api.getAwsStatus(),
      api.listMcpServers(),
      ...providerNames.map((n) => api.testProvider(n)),
    ]);
    if (!live.current) return;
    if (c.status === "fulfilled") setClis(c.value);
    if (a.status === "fulfilled") setAws(a.value);
    if (m.status === "fulfilled") setMcp(m.value);
    setFailed({ cli: c.status === "rejected", aws: a.status === "rejected", mcp: m.status === "rejected" });
    const next: ProviderTests = {};
    providerNames.forEach((n, i) => {
      const r = t[i]!;
      next[n] = { ok: r.status === "fulfilled" && (r.value as { ok: boolean }).ok };
    });
    if (withProviders) setTests(next);
    setCheckedAt(new Date().toLocaleTimeString());
    setBusy(false);
  }
  useEffect(() => {
    if (autoCheck) void checkAll(false);
    // Once per mount; Check all re-runs it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cliTiles = CLI_TILES.map((m) => cliTile(m, clis?.find((c) => c.id === m.id), busy && !clis, Boolean(failed.cli)));
  const modelTiles = [bedrockTile(config, aws, Boolean(failed.aws), tests, busy), apiProviderTile(config, "anthropic", tests, busy), apiProviderTile(config, "openai-compatible", tests, busy)];
  const list = layout === "list";

  return <section className="vs-tools-board" data-testid="tools-board" aria-labelledby="tools-board-title">
    <div className="vs-tools-board-head">
      <div>
        <h3 id="tools-board-title">Tools &amp; connections</h3>
        <p className="vs-tool-help-dim" role="status" data-testid="tools-board-status">
          {busy ? (list ? "Checking… No prompt is sent." : "Checking… (CLI version and login checks, AWS CLI, model lists, MCP). No prompt is sent.") : checkedAt ? `Checked at ${checkedAt}. A login can expire; a model list does not prove a chat works.` : "Not checked yet. Click Check all to start."}
        </p>
      </div>
      <button type="button" className="vs-btn" data-testid="tools-check-all" disabled={busy} onClick={() => void checkAll(true)}>
        <ArrowsClockwise size={16} aria-hidden="true" /> {busy ? "Checking…" : "Check all"}
      </button>
    </div>
    <Group title={list ? PLAIN_GROUPS.clis : "Agent CLIs"} tiles={cliTiles} onOpen={onOpen} layout={layout} />
    <Group title={list ? PLAIN_GROUPS.models : "Model access"} tiles={modelTiles} onOpen={onOpen} layout={layout} />
    <Group title={list ? PLAIN_GROUPS.extras : "Tools and extras"} tiles={[mcpTile(mcp, Boolean(failed.mcp)), ...extraTiles(siteDecoder === true)]} onOpen={onOpen} layout={layout} />
  </section>;
}
