import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, CheckCircle, ShieldCheck } from "@phosphor-icons/react";
import type { CliId, CliStatus } from "@shared/types";
import { CLI_LOGIN_STEPS } from "@shared/cli-engines";
import { useStore } from "../store";
import { CliToolsSection, ProvidersEditor, AgentEditor } from "./Settings";
import { McpSection } from "./McpSettings";
import { SkillsSection } from "../components/SkillsSection";
import { FoldersSection } from "../components/FoldersSection";
import { ToolsBoard } from "../components/ToolsBoard";
import { connectionState } from "../lib/connections";
import { DEMO_AI_NOTE } from "../lib/demo-ai";
import { checkClis, onCliStatus } from "../lib/cli-status";
import { plainStatus, type ToolTarget } from "../lib/tool-board";
import { useShowAllTools } from "../lib/rail-mode";

const GUIDES: { id: CliId; name: string; initial: string; description: string; source: string; detail: string }[] = [
  { id: "claude", name: "Claude Code", initial: "C", description: "Your external Claude account", source: "https://code.claude.com/docs/en/authentication", detail: "Sign in through the official CLI with your subscription or Console account. This does not set up Anthropic as an AI service with a key. For AWS billing, use the Bedrock connection below." },
  { id: "antigravity", name: "Antigravity CLI", initial: "A", description: "Your Google account", source: "https://antigravity.google/docs/cli/headless", detail: "Google's agent CLI, run as `agy` (it replaced the Gemini CLI). Install it from the official page, run `agy` once and sign in with the Google account that holds your subscription. Studio checks the sign-in with the zero-turn `agy -p /quota` query. Chat uses the default sign-in; a build finds it only with “Use my own agents & plugins” on." },
  { id: "kiro", name: "Kiro CLI", initial: "K", description: "Your Kiro account", source: "https://repost.aws/knowledge-center/kiro-iam-identity-center-auth", detail: "Use the login options offered by your installed Kiro CLI. Signing in through IAM Identity Center needs a start URL and a region. A Kiro login is separate from AWS credentials for Bedrock." },
  { id: "codex", name: "Codex CLI", initial: "O", description: "Existing Codex integration", source: "https://developers.openai.com/codex/auth/", detail: "The existing Codex adapter remains available. Complete its own login first, then enable it for chat. Your CLI owns its account credentials." },
];

import { StatusLabel, CommandLine } from "../components/CommandLine";
export { StatusLabel, CommandLine };

function SourceLink({ href, children }: { href: string; children: ReactNode }) {
  return <a className="vs-source-link" href={href} target="_blank" rel="noopener noreferrer">{children}<ArrowUpRight size={14} aria-hidden="true" /></a>;
}

/** Editors mount only when requested: opening a guide never starts CLI probes. */
function Editor({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <details className="vs-connection-editor" onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary>{title}</summary>{open && <div className="vs-connection-editor-body">{children}</div>}
  </details>;
}

function AwsGuide() {
  const [profile, setProfile] = useState("");
  const validProfile = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(profile);
  return <section aria-labelledby="aws-guide-title">
    <div className="vs-connection-heading"><div><p className="vs-eyebrow">AWS / AMAZON BEDROCK</p><h2 id="aws-guide-title">Use your own AWS account.</h2></div></div>
    <p className="vs-connection-muted">Vault Studio does not create an AWS account or grant access.</p>
    <ol className="vs-connection-steps">
      <li><strong>Get an account and a least-privilege role</strong><p>Use your own AWS account. Protect the root account with MFA; do not use root access keys. Sign in as a user or role that has only the Bedrock permissions it needs.</p></li>
      <li><strong>Sign in outside Studio</strong><p>With AWS CLI v2 installed, set up a sign-in profile with your IAM Identity Center start URL and region. That region can differ from the Bedrock region. Never paste credentials, browser cookies or MFA codes into a chat.</p>
        <CommandLine command="aws configure sso" />
        <label className="vs-profile-label" htmlFor="aws-guide-profile">Your existing AWS profile name</label>
        <input id="aws-guide-profile" className="vs-input" value={profile} onChange={(e) => setProfile(e.target.value)} placeholder="e.g. my-aws-profile" autoComplete="off" spellCheck={false} aria-describedby="aws-profile-help" />
        <p id="aws-profile-help" className="vs-connection-muted">Used only to format commands, never saved or executed. Letters, numbers, dots, underscores and hyphens; start with a letter or number.</p>
        {validProfile && <><CommandLine command={`aws sso login --profile ${profile}`} /><CommandLine command={`aws sts get-caller-identity --profile ${profile}`} /></>}
        {profile && !validProfile && <p role="alert">Enter a profile name using the characters listed above. Do not paste a command.</p>}
      </li>
      <li><strong>Verify identity, then verify model access</strong><p>Check that the returned account and role are the ones you intended. STS success proves identity only. Bedrock needs model access in the selected region, invoke permissions, any use-case form the model maker asks for and sufficient quota. Cross-account access needs both permission to assume the role and a matching trust policy.</p></li>
      <li><strong>Connect Bedrock in Studio</strong><p>Add Bedrock as an AI service with that profile and region. Load the actual model list, choose a model and save. A successful model-list check does not prove inference access; a real chat may incur charges. Set a budget before sending a prompt.</p></li>
    </ol>
    <div className="vs-source-links"><SourceLink href="https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html">AWS SSO guide</SourceLink><SourceLink href="https://docs.aws.amazon.com/bedrock/latest/userguide/model-access.html">Bedrock model access</SourceLink></div>
    <Editor title="Set up AI services and Bedrock"><ProvidersEditor /></Editor>
  </section>;
}

function AttachmentsGuide() {
  const setView = useStore((s) => s.setView);
  return <section aria-labelledby="attachments-title">
    <p className="vs-eyebrow">CONTEXT / TOOLS / EXTENSIONS</p><h2 id="attachments-title">Attach deliberately. Review before enabling.</h2>
    <p className="vs-connection-muted">These use the existing import and configuration APIs. Nothing is installed just by opening this page.</p>
    <Editor title="Workspace folders and files"><p>Grant only the folders this workspace needs. Files can then be uploaded or browsed inside those roots. This is file access, not a universal document-to-chat attachment feature.</p><FoldersSection /><button type="button" className="vs-btn vs-btn-ghost" onClick={() => setView("files")}>Open Files</button></Editor>
    <Editor title="Apps and tools"><p>Apps connect agents to tools and data. Preview an imported setup, review its secrets and permissions, then test and turn on the ones you chose. Each agent also needs its own list of allowed apps.</p><McpSection /></Editor>
    <Editor title="Skills and reusable instructions"><p>Import reviewed SKILL.md folders from a local checkout. Preview the actual files before accepting. Importing a skill does not guarantee that the commands it mentions exist.</p><SkillsSection /></Editor>
    <Editor title="Agents and their tool permissions"><AgentEditor /></Editor>
  </section>;
}

export function Connections() {
  // The guides are for "Show all tools", and stay folded until asked for.
  const showAll = useShowAllTools();
  const [guidesOpen, setGuidesOpen] = useState(false);
  const [section, setSection] = useState<"agents" | "aws" | "attachments">("agents");
  const [selected, setSelected] = useState<CliId>("claude");
  const [clis, setClis] = useState<CliStatus[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [checkedAt, setCheckedAt] = useState<string>();
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    // The Tools board's Check all and this tab's check share one result.
    const off = onCliStatus((list) => { if (live.current) { setClis(list); setCheckedAt(new Date().toLocaleTimeString()); } });
    return () => { live.current = false; off(); };
  }, []);
  const config = useStore((s) => s.config);
  const setView = useStore((s) => s.setView);
  const openSettingsAt = useStore((s) => s.openSettingsAt);
  const guide = GUIDES.find((g) => g.id === selected)!;
  /** Show one guide tab; the Guides fold opens with it. */
  function showGuide(next: "agents" | "aws" | "attachments") { setSection(next); setGuidesOpen(true); }
  function openToolTarget(t: ToolTarget) {
    if (t.kind === "userscripts") return setView("userscripts");
    if (t.kind === "slacker") return openSettingsAt("slacker");
    if (t.kind === "mcp" && t.action === "import") return openSettingsAt("mcp-import");
    // Simple view has no guides on this page: a row opens its place in Settings.
    if (!showAll) return openSettingsAt(t.kind === "mcp" ? "apps" : t.kind === "skills" ? "slacker" : "providers");
    if (t.kind === "cli") { showGuide("agents"); setSelected(t.id); }
    else if (t.kind === "providers") showGuide(t.type === "bedrock" ? "aws" : "agents");
    else showGuide("attachments");
  }
  async function check() {
    setBusy(true); setError(""); setClis(undefined); setCheckedAt(undefined);
    try { const result = await checkClis(); if (live.current) { setClis(result); setCheckedAt(new Date().toLocaleTimeString()); } }
    catch (e) { if (live.current) setError(e instanceof Error ? e.message : "Could not check local CLIs."); }
    finally { if (live.current) setBusy(false); }
  }
  return <div className="vs-scroll vs-connections" data-testid="connections-view">
    {/* A plain title, one help line, then the data note kept small under it. */}
    <header className="vs-connections-head" data-testid="connections-head">
      <h1>Connections</h1>
      <p className="vs-connections-help" data-testid="connections-help">Connect the AI tools and services Studio can use.</p>
      <p className="vs-data-note" data-testid="connections-data-note"><ShieldCheck size={16} aria-hidden="true" /><span><strong>Know where your data goes.</strong> Each AI service sees what you send it. Read its terms first. Separate data folders do not isolate accounts. Use separate OS users instead.</span></p>
    </header>
    <ToolsBoard autoCheck={false} onOpen={openToolTarget} layout="list" />
    {/* The plain Demo AI note: shown in both views, outside the guides. */}
    {Object.values(config?.providers ?? {}).some((p) => p.type === "mock") && <p role="note" data-testid="connections-demo-note" className="vs-connection-muted">{DEMO_AI_NOTE}</p>}
    {showAll && <details className="vs-connection-editor vs-connection-guides" data-testid="connections-guides" open={guidesOpen} onToggle={(e) => setGuidesOpen(e.currentTarget.open)}>
    <summary>Guides</summary>
    {guidesOpen && <div className="vs-connection-editor-body">
    <nav className="vs-connection-tabs" aria-label="Connection sections">
      {([['agents', 'AI tools on this computer'], ['aws', 'AWS & API access'], ['attachments', 'Attachments & tools']] as const).map(([id, label]) => <button type="button" key={id} aria-pressed={section === id} onClick={() => setSection(id)}>{label}</button>)}
    </nav>
    {section === "agents" && <section aria-labelledby="agent-connections-title">
      <div className="vs-connection-heading"><div><h2 id="agent-connections-title">Sign in to an AI tool.</h2><p className="vs-connection-muted">Login stays with the tool's own program. Studio never asks for your password or browser login token.</p></div><button type="button" className="vs-btn vs-btn-ghost" disabled={busy} onClick={() => void check()}>{busy ? "Checking…" : "Check installed tools"}</button></div>
      <p className="vs-connection-muted" role="status">{busy ? "Running version and supported login-status commands on this computer. No model prompt is sent." : checkedAt ? `CLI check completed at ${checkedAt}. Login status can expire; this does not prove a model call works.` : "Not checked this visit. Configuration and installed software are not proof of access."}</p>
      {error && <p role="alert" className="vs-connection-error">Check failed: {error}. No current login result is available.</p>}
      <div className="vs-provider-layout"><div className="vs-provider-list" role="group" aria-label="Agent login guides">
        {GUIDES.map((g) => <button type="button" key={g.id} className="vs-provider-choice" aria-pressed={selected === g.id} onClick={() => setSelected(g.id)}><span className="vs-provider-initial" aria-hidden="true">{g.initial}</span><span><strong>{g.name}</strong><small>{g.description}</small><StatusLabel state={plainStatus(connectionState(clis?.find((c) => c.id === g.id), busy, Boolean(error)))} /></span><ArrowUpRight size={18} aria-hidden="true" /></button>)}
      </div><article className="vs-provider-guide" aria-label={`${guide.name} login guide`}>
        <p className="vs-eyebrow">OFFICIAL LOGIN / YOUR ACCOUNT</p><h3>{guide.name}</h3><p>{guide.detail}</p>
        <ol className="vs-login-commands">{CLI_LOGIN_STEPS[selected].map((step) => <li key={step.cmd}><CommandLine command={step.cmd} /><p>{step.note}</p></li>)}</ol>
        <p><strong>Then enable “Use for chat”</strong> below and choose the CLI in Chat. A saved toggle does not prove the CLI is installed or signed in.</p>
        <SourceLink href={guide.source}>Official authentication guide</SourceLink>
      </article></div>
      <div className="vs-connection-caution"><CheckCircle size={19} aria-hidden="true" /><p><strong>Same computer, same user.</strong> Complete login where Studio runs, including inside WSL if Studio runs there. A Windows login is not automatically a WSL login. Native Windows command shims and CLI versions need individual verification.</p></div>
      <div className="vs-connection-caution"><ShieldCheck size={19} aria-hidden="true" /><p><strong>AI tools have their own permissions.</strong> An AI tool on this computer uses its own tool permissions, not Studio's per-tool approval cards. “Use my own agents &amp; plugins” relaxes confinement. Keep it off until you have reviewed the CLI's configuration.</p></div>
      <Editor title="Set up AI tools on this computer"><CliToolsSection /></Editor>
      <Editor title="Set up AI services with a key"><p>A key for an AI service is separate from an AI tool's subscription login. Keys stay in the local secret store. Do not paste a subscription login token into a key field.</p><ProvidersEditor /></Editor>
    </section>}
    {section === "aws" && <AwsGuide />}
    {section === "attachments" && <AttachmentsGuide />}
    <footer className="vs-connections-footer">AI service documentation can change. This page grants no account access.</footer>
    </div>}
    </details>}
  </div>;
}
