import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, CheckCircle, PlugsConnected, ShieldCheck } from "@phosphor-icons/react";
import type { CliId, CliStatus } from "@shared/types";
import { CLI_LOGIN_STEPS } from "@shared/cli-engines";
import { useStore } from "../store";
import { CliToolsSection, ProvidersEditor, AgentEditor } from "./Settings";
import { McpSection } from "./McpSettings";
import { SkillsSection } from "../components/SkillsSection";
import { FoldersSection } from "../components/FoldersSection";
import { ToolsBoard } from "../components/ToolsBoard";
import { connectionState } from "../lib/connections";
import { checkClis, onCliStatus } from "../lib/cli-status";
import type { ToolTarget } from "../lib/tool-board";

const GUIDES: { id: CliId; name: string; initial: string; description: string; source: string; detail: string }[] = [
  { id: "claude", name: "Claude Code", initial: "C", description: "Your external Claude account", source: "https://code.claude.com/docs/en/authentication", detail: "Sign in through the official CLI with your subscription or Console account. This does not configure the separate Anthropic API provider. For AWS billing, use the Bedrock connection below." },
  { id: "gemini", name: "Gemini CLI", initial: "G", description: "API key, Vertex AI or an enterprise licence", source: "https://geminicli.com/docs/get-started/authentication/", detail: "Since 18 June 2026 Google sign-in here works only for Code Assist Standard/Enterprise licences; personal Google accounts (free, AI Pro, AI Ultra) are refused and belong on the Antigravity CLI. A Gemini API key or Vertex AI still works. This adapter has no non-interactive login probe, so an installed Gemini CLI remains unverified here." },
  { id: "antigravity", name: "Antigravity CLI", initial: "A", description: "Your Google account (Gemini subscription)", source: "https://antigravity.google/docs/cli/headless", detail: "Google's successor to the Gemini CLI, run as `agy`. Install it from the official page, run `agy` once and sign in with the Google account that holds your subscription. Studio checks the sign-in with the zero-turn `agy -p /quota` query. Chat uses the default sign-in; a build finds it only with “Use my own agents & plugins” on." },
  { id: "kiro", name: "Kiro CLI", initial: "K", description: "Personal or organisation-managed access", source: "https://repost.aws/knowledge-center/kiro-iam-identity-center-auth", detail: "Use the login options offered by your installed Kiro CLI. Organisation access requires the administrator's IAM Identity Center start URL, region and entitlement. A Kiro login is separate from AWS credentials for Bedrock." },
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
  const [audience, setAudience] = useState<"external" | "internal">("external");
  const [profile, setProfile] = useState("");
  const validProfile = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(profile);
  return <section aria-labelledby="aws-guide-title">
    <div className="vs-connection-heading"><div><p className="vs-eyebrow">AWS / AMAZON BEDROCK</p><h2 id="aws-guide-title">Choose the right account first.</h2></div></div>
    <div className="vs-seg" role="group" aria-label="AWS setup guidance">
      <button type="button" aria-pressed={audience === "external"} onClick={() => setAudience("external")}>External AWS account</button>
      <button type="button" aria-pressed={audience === "internal"} onClick={() => setAudience("internal")}>Organisation-managed account</button>
    </div>
    <p className="vs-connection-muted">This changes the instructions, not your account or permissions. Vault Studio does not create an AWS account or grant access.</p>
    <ol className="vs-connection-steps">
      <li><strong>{audience === "external" ? "Get an account and a least-privilege role" : "Request your approved account and role"}</strong><p>{audience === "external" ? "Use your own AWS account or an account assigned by your administrator. Protect the root account with MFA; do not use root access keys. Ask the administrator for an IAM Identity Center assignment with the required Bedrock permissions." : "Use your organisation's approved account-access process. Your corporate browser login alone is not an AWS IAM session. The account owner must grant the role and approve the model, region, data classification and costs. Do not substitute a personal account."}</p></li>
      <li><strong>{audience === "external" ? "Sign in outside Studio" : "Obtain temporary AWS credentials"}</strong><p>{audience === "external" ? "With AWS CLI v2 installed, configure the SSO profile with the start URL and SSO region supplied by your administrator. The SSO region can differ from the Bedrock region." : "Use the credential tool documented by your organisation. Use the commands below only if your assigned account uses standard IAM Identity Center. Never paste credentials, browser cookies or MFA codes into a chat."}</p>
        {audience === "external" && <CommandLine command="aws configure sso" />}
        <label className="vs-profile-label" htmlFor="aws-guide-profile">Your existing AWS profile name</label>
        <input id="aws-guide-profile" className="vs-input" value={profile} onChange={(e) => setProfile(e.target.value)} placeholder="e.g. my-aws-profile" autoComplete="off" spellCheck={false} aria-describedby="aws-profile-help" />
        <p id="aws-profile-help" className="vs-connection-muted">Used only to format commands, never saved or executed. Letters, numbers, dots, underscores and hyphens; start with a letter or number.</p>
        {validProfile && <>{audience === "external" && <CommandLine command={`aws sso login --profile ${profile}`} />}<CommandLine command={`aws sts get-caller-identity --profile ${profile}`} /></>}
        {profile && !validProfile && <p role="alert">Enter a profile name using the characters listed above. Do not paste a command.</p>}
      </li>
      <li><strong>Verify identity, then verify model access</strong><p>Check that the returned account and role are the ones you intended. STS success proves identity only. Bedrock needs model access in the selected region, invoke permissions, any required provider use-case approval and sufficient quota. Cross-account access needs both permission to assume the role and a matching trust policy.</p></li>
      <li><strong>Connect Bedrock in Studio</strong><p>Add a Bedrock provider with that profile and region. Load the actual model list, choose a model and save. A successful model-list check does not prove inference access; a real chat may incur charges. Set a budget before sending a prompt.</p></li>
    </ol>
    <div className="vs-source-links"><SourceLink href="https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html">AWS SSO guide</SourceLink><SourceLink href="https://docs.aws.amazon.com/bedrock/latest/userguide/model-access.html">Bedrock model access</SourceLink></div>
    <Editor title="Configure API providers and Bedrock"><ProvidersEditor /></Editor>
  </section>;
}

function AttachmentsGuide() {
  const setView = useStore((s) => s.setView);
  return <section aria-labelledby="attachments-title">
    <p className="vs-eyebrow">CONTEXT / TOOLS / EXTENSIONS</p><h2 id="attachments-title">Attach deliberately. Review before enabling.</h2>
    <p className="vs-connection-muted">These use the existing import and configuration APIs. Nothing is installed just by opening this page.</p>
    <Editor title="Workspace folders and files"><p>Grant only the folders this workspace needs. Files can then be uploaded or browsed inside those roots. This is file access, not a universal document-to-chat attachment feature.</p><FoldersSection /><button type="button" className="vs-btn vs-btn-ghost" onClick={() => setView("files")}>Open Files</button></Editor>
    <Editor title="MCP tools and data connectors"><p>MCP connects agents to tools and data. Preview imported configuration, review secrets and permissions, then test and enable selected servers. Each agent also needs an explicit server allowlist.</p><McpSection /></Editor>
    <Editor title="Skills and reusable instructions"><p>Import reviewed SKILL.md folders from a local checkout. Preview the actual files before accepting. A skill import does not install ECC hooks or guarantee that commands referenced by the skill exist.</p><SkillsSection /></Editor>
    <Editor title="Agents and their tool permissions"><AgentEditor /></Editor>
    <div className="vs-interop">
      <h3>Where ECC and KiroCrew fit</h3>
      <div><strong>ECC</strong><p>A harness configuration and workflow toolkit. Review selected skills for import, or use it inside its supported CLI. Native hooks, rules and plugins are not automatically translated into Studio's agent loop.</p><SourceLink href="https://github.com/affaan-m/ecc">ECC repository</SourceLink></div>
      <div><strong>KiroCrew</strong><p>An orchestration system with its own gateway and agent runtime. Kiro CLI support does not attach a Crew gateway, its running sessions or its permission system. Direct Crew session control is not implemented here.</p><SourceLink href="https://github.com/kirodotdev/kirocrew">KiroCrew repository</SourceLink></div>
      <div><strong>Local panels</strong><p>Use the existing plugin API for your own apps. Panel frames are isolated in the browser, but server-side plugins run as trusted code with Studio's privileges. Install only code you have reviewed.</p><button type="button" className="vs-btn vs-btn-ghost" onClick={() => setView("panels")}>Open Panels</button></div>
    </div>
  </section>;
}

export function Connections() {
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
  function openToolTarget(t: ToolTarget) {
    if (t.kind === "cli") { setSection("agents"); setSelected(t.id); }
    else if (t.kind === "providers") setSection(t.type === "bedrock" ? "aws" : "agents");
    else if (t.kind === "mcp" && t.action === "import") openSettingsAt("mcp-import");
    else if (t.kind === "mcp" || t.kind === "skills") setSection("attachments");
    else if (t.kind === "slacker") openSettingsAt("slacker");
    else setView("userscripts");
  }
  async function check() {
    setBusy(true); setError(""); setClis(undefined); setCheckedAt(undefined);
    try { const result = await checkClis(); if (live.current) { setClis(result); setCheckedAt(new Date().toLocaleTimeString()); } }
    catch (e) { if (live.current) setError(e instanceof Error ? e.message : "Could not check local CLIs."); }
    finally { if (live.current) setBusy(false); }
  }
  return <div className="vs-scroll vs-connections" data-testid="connections-view">
    <header className="vs-connections-hero">
      <div><p className="vs-eyebrow"><PlugsConnected size={16} aria-hidden="true" /> CONNECTIONS</p><h1>Your tools.<br />One workbench.</h1><p>Choose an account, sign in with its official tool, then bring the right context into Studio.</p></div>
      <aside className="vs-boundary-note"><ShieldCheck size={23} aria-hidden="true" /><strong>Keep work and personal separate.</strong><p>Use approved providers for internal or customer data. A personal Claude, Google or Kiro login is not approval to send it there.</p><p>Separate data homes alone are not a security boundary. Use separate OS users or isolated environments for different trust levels.</p></aside>
    </header>
    <ol className="vs-workflow-strip" aria-label="Connection workflow"><li><span>01</span> Choose account</li><li><span>02</span> Sign in locally</li><li><span>03</span> Attach context</li><li><span>04</span> Review &amp; run</li></ol>
    <ToolsBoard autoCheck={false} onOpen={openToolTarget} />
    <nav className="vs-connection-tabs" aria-label="Connection sections">
      {([['agents', 'Agent CLIs'], ['aws', 'AWS & API access'], ['attachments', 'Attachments & tools']] as const).map(([id, label]) => <button type="button" key={id} aria-pressed={section === id} onClick={() => setSection(id)}>{label}</button>)}
    </nav>
    {section === "agents" && <section aria-labelledby="agent-connections-title">
      <div className="vs-connection-heading"><div><h2 id="agent-connections-title">Bring your own agent.</h2><p className="vs-connection-muted">Login stays with the provider's CLI. Studio never asks for your password or browser login token.</p></div><button type="button" className="vs-btn vs-btn-ghost" disabled={busy} onClick={() => void check()}>{busy ? "Checking…" : "Check installed CLIs"}</button></div>
      <p className="vs-connection-muted" role="status">{busy ? "Running version and supported login-status commands on the Studio host. No model prompt is sent." : checkedAt ? `CLI check completed at ${checkedAt}. Login status can expire; this does not prove a model call works.` : "Not checked this visit. Configuration and installed software are not proof of access."}</p>
      {error && <p role="alert" className="vs-connection-error">Check failed: {error}. No current login result is available.</p>}
      <div className="vs-provider-layout"><div className="vs-provider-list" role="group" aria-label="Agent login guides">
        {GUIDES.map((g) => <button type="button" key={g.id} className="vs-provider-choice" aria-pressed={selected === g.id} onClick={() => setSelected(g.id)}><span className="vs-provider-initial" aria-hidden="true">{g.initial}</span><span><strong>{g.name}</strong><small>{g.description}</small><StatusLabel state={connectionState(clis?.find((c) => c.id === g.id), busy, Boolean(error))} /></span><ArrowUpRight size={18} aria-hidden="true" /></button>)}
      </div><article className="vs-provider-guide" aria-label={`${guide.name} login guide`}>
        <p className="vs-eyebrow">OFFICIAL LOGIN / YOUR ACCOUNT</p><h3>{guide.name}</h3><p>{guide.detail}</p>
        <ol className="vs-login-commands">{CLI_LOGIN_STEPS[selected].map((step) => <li key={step.cmd}><CommandLine command={step.cmd} /><p>{step.note}</p></li>)}</ol>
        <p><strong>Then enable “Use for chat”</strong> below and choose the CLI in Chat. A saved toggle does not prove the CLI is installed or signed in.</p>
        <SourceLink href={guide.source}>Official authentication guide</SourceLink>
      </article></div>
      <div className="vs-connection-caution"><CheckCircle size={19} aria-hidden="true" /><p><strong>Same host, same user.</strong> Complete login where Studio runs, including inside WSL if that is your host. A Windows login is not automatically a WSL login. Native Windows command shims and CLI versions need individual verification.</p></div>
      <div className="vs-connection-caution"><ShieldCheck size={19} aria-hidden="true" /><p><strong>CLI permissions are different.</strong> A child CLI uses its own tool permissions, not Studio's per-tool approval cards. “Use my own agents &amp; plugins” relaxes confinement. Keep it off until you have reviewed the CLI's configuration.</p></div>
      <Editor title="Configure agent CLIs"><CliToolsSection /></Editor>
      <Editor title="Configure direct API providers"><p>Direct API access is separate from CLI subscription login. Keys stay in the local secret store. Do not paste a subscription login token into an API-key field.</p><ProvidersEditor /></Editor>
      {Object.values(config?.providers ?? {}).some((p) => p.type === "mock") && <p role="alert" className="vs-connection-error">A mock provider exists in this configuration. It produces synthetic responses, not AI output. Remove it from Providers before using this workspace for real work.</p>}
    </section>}
    {section === "aws" && <AwsGuide />}
    {section === "attachments" && <AttachmentsGuide />}
    <footer className="vs-connections-footer">Guidance researched 12 October 2026. Provider documentation can change. No account access has been granted by this page.</footer>
  </div>;
}
