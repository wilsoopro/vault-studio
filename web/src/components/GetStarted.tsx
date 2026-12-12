/**
 * web/src/components/GetStarted.tsx — the Home "Get started" checklist: the
 * things a new user does once, each with one button and a tick that reads
 * live state (config, the agent CLI row, chat sessions, builds).
 * 2026-12-05: the CLI step follows the agent CLI the user chose in setup
 * (the default provider when it is a CLI), else Claude Code. When chat
 * already runs on a signed-in agent CLI and no AWS profile is set, the AWS
 * step is left out: that user does not need an AWS account to chat.
 * Hidden when every step is done or the user dismisses it (this browser).
 */
import { useEffect, useState } from "react";
import type { CliStatus } from "@shared/types";
import { api, type PublicConfig } from "../api/client";
import { useStore } from "../store";

const DISMISS_KEY = "vs-get-started-dismissed";

interface Step {
  id: string;
  label: string;
  done: boolean;
  actions: { label: string; onClick: () => void }[];
}

/** The agent CLI the checklist is about: the chat default when that is a CLI, else Claude Code. */
export function getStartedToolId(config: Pick<PublicConfig, "providers" | "defaultProvider">): string {
  const current = config.providers[config.defaultProvider];
  return current?.type === "cli" && current.cli ? current.cli : "claude";
}

/** True when the AWS step should be listed: chat is not on an agent CLI, or an AWS profile is already in play. */
export function showAwsStep(config: Pick<PublicConfig, "providers" | "defaultProvider">): boolean {
  const current = config.providers[config.defaultProvider];
  if (current?.type !== "cli") return true;
  return Object.values(config.providers).some((p) => p.type === "bedrock" && Boolean(p.profile));
}

export function GetStarted({ buildsCount }: { buildsCount: number }) {
  const config = useStore((s) => s.config);
  const sessions = useStore((s) => s.sessions);
  const setView = useStore((s) => s.setView);
  const openProviderSetup = useStore((s) => s.openProviderSetup);
  const openBudgetSetup = useStore((s) => s.openBudgetSetup);
  const refreshConfig = useStore((s) => s.refreshConfig);
  const [clis, setClis] = useState<CliStatus[] | undefined>();
  const [msg, setMsg] = useState<string | undefined>();
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(DISMISS_KEY) === "1"; } catch { return false; }
  });

  useEffect(() => {
    let live = true;
    api.getClis().then((list) => { if (live) setClis(list); }).catch(() => {});
    return () => { live = false; };
  }, []);

  if (!config || dismissed) return null;

  const bedrock = Object.values(config.providers).find((p) => p.type === "bedrock");
  const toolId = getStartedToolId(config);
  const tool = clis?.find((c) => c.id === toolId);
  const toolName = tool?.label ?? (toolId === "claude" ? "Claude Code" : "your AI tool");
  const setTool = (next: CliStatus) => setClis((list) => (list ? list.map((c) => (c.id === next.id ? next : c)) : [next]));
  const awsStep: Step[] = showAwsStep(config) ? [
    {
      id: "aws",
      label: "Connect your AWS account (Bedrock)",
      done: Boolean(bedrock?.profile) && Boolean(config.defaultModel),
      actions: [
        { label: "Set up", onClick: openProviderSetup },
        {
          label: "Refresh AWS sign-in",
          onClick: () => void api.awsLogin().then(() => setMsg("A sign-in window opened. Finish there, then Test connection in Settings.")).catch((e: Error) => setMsg(e.message)),
        },
      ],
    },
  ] : [];
  const steps: Step[] = [
    ...awsStep,
    {
      id: "cli",
      label: `Turn on ${toolName} for chat`,
      done: tool?.chatEnabled === true,
      // Still checking counts as installed; the server says so plainly if it is not.
      // Sign in is offered only when the CLI itself reports it needs one: an
      // already signed-in tool (e.g. Claude Code through Bedrock) goes straight to the toggle.
      actions: tool?.installed !== false
        ? [
            ...(tool?.auth === "login-needed"
              ? [{ label: "Sign in", onClick: () => void api.cliLogin(toolId).then(() => setMsg("A sign-in window opened. Finish signing in there, then come back and click Turn on for chat.")).catch((e: Error) => setMsg(e.message)) }]
              : []),
            {
              label: "Turn on for chat",
              onClick: () => void api.saveCli(toolId, { chatEnabled: true }).then((c) => { setTool(c); void refreshConfig(); setMsg(`${c.label} is in the chat provider list now. Pick it in the dropdown above the composer.`); }).catch((e: Error) => setMsg(e.message)),
            },
          ]
        : [{ label: "How to install", onClick: openProviderSetup }],
    },
    {
      id: "budget",
      label: "Set a monthly spending limit",
      done: (config.budget?.monthlyUsd ?? 0) > 0,
      actions: [{ label: "Set budget", onClick: openBudgetSetup }],
    },
    { id: "chat", label: "Send your first chat", done: sessions.length > 0, actions: [{ label: "Open Chat", onClick: () => setView("chat") }] },
    { id: "build", label: "Create a project and run your first build", done: buildsCount > 0, actions: [{ label: "Open Projects", onClick: () => setView("builds") }] },
  ];
  const remaining = steps.filter((s) => !s.done).length;
  if (remaining === 0) return null;

  return (
    <section aria-label="Get started" data-testid="get-started" className="vs-card" style={{ padding: 14, margin: "12px 0" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <strong>Get started</strong>
        <span className="vs-chip">{steps.length - remaining} of {steps.length} done</span>
        <span style={{ flex: 1 }} />
        <button
          type="button"
          className="vs-btn-ghost vs-btn"
          data-testid="get-started-dismiss"
          onClick={() => { try { localStorage.setItem(DISMISS_KEY, "1"); } catch { /* private mode */ } setDismissed(true); }}
        >
          Hide
        </button>
      </div>
      <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6 }}>
        {steps.map((s) => (
          <li key={s.id} data-testid={`get-started-${s.id}`} data-done={s.done} style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span aria-label={s.done ? "done" : "to do"} style={{ width: 18, textAlign: "center", color: s.done ? "var(--ok, #38a169)" : "var(--text-faint)" }}>
              {s.done ? "✓" : "○"}
            </span>
            <span style={{ flex: 1, minWidth: 200, textDecoration: s.done ? "line-through" : undefined, color: s.done ? "var(--text-faint)" : undefined }}>{s.label}</span>
            {!s.done && s.actions.map((a) => (
              <button key={a.label} type="button" className="vs-btn-ghost vs-btn" data-testid={`get-started-${s.id}-${a.label.toLowerCase().replace(/\s+/g, "-")}`} onClick={a.onClick}>
                {a.label}
              </button>
            ))}
          </li>
        ))}
      </ol>
      {msg && <p role="status" style={{ fontSize: 12, color: "var(--text-dim)", margin: "8px 0 0" }}>{msg}</p>}
    </section>
  );
}
