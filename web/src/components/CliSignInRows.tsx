/**
 * web/src/components/CliSignInRows.tsx — "Your AI" Basics: one short row per
 * agent tool found on this computer (Claude Code, Codex, Gemini / Antigravity,
 * Kiro) saying whether it is signed in, with one button to its full row under
 * Advanced. A tool that is not installed has no row, so a Bedrock-only user
 * sees nothing extra. It shares the one check Settings makes on open
 * (lib/cli-status.ts) and hears every later one.
 */
import { useEffect, useState } from "react";
import { Check } from "@phosphor-icons/react";
import type { CliStatus } from "@shared/types";
import { checkClis, onCliStatus } from "../lib/cli-status";

export type CliSignInRow = Pick<CliStatus, "id" | "label" | "installed" | "auth">;

/** The word shown for a tool's sign-in state. */
export function cliSignInWord(auth: CliStatus["auth"]): string {
  return auth === "ok" ? "Signed in" : auth === "login-needed" ? "Not signed in" : "Not checked";
}

export function CliSignInRowsView({ clis, onOpen }: { clis: readonly CliSignInRow[] | undefined; onOpen: (id: CliStatus["id"]) => void }) {
  const found = (clis ?? []).filter((c) => c.installed);
  if (found.length === 0) return null;
  // One short line (it wraps on a narrow screen): the first Settings screen has no room for a list.
  return (
    <ul data-testid="cli-signin-rows" aria-label="Agent tools on this computer" style={{ display: "flex", flexWrap: "wrap", gap: "2px 14px", listStyle: "none", margin: 0, padding: 0, fontSize: 12 }}>
      {found.map((c) => (
        <li key={c.id} data-testid={`cli-signin-${c.id}`} data-auth={c.auth} style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
          <span style={{ color: "var(--text-dim)" }}>{c.label}:</span>
          {c.auth === "ok" && <Check size={12} weight="bold" color="var(--ok)" aria-hidden="true" />}
          {/* One control per tool: its state in a word, and a press opens its full row under Advanced. */}
          <button type="button" className="vs-link" data-testid={`cli-signin-open-${c.id}`} aria-label={`${c.label}: ${cliSignInWord(c.auth)}. Open its settings.`} style={{ background: "none", border: 0, padding: 0, font: "inherit" }} onClick={() => onOpen(c.id)}>
            {cliSignInWord(c.auth)}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function CliSignInRows({ onOpen }: { onOpen: (id: CliStatus["id"]) => void }) {
  const [clis, setClis] = useState<CliStatus[] | undefined>();
  useEffect(() => {
    const off = onCliStatus(setClis);
    // Joins the check the Tools board and the Agent CLI rows make on the same
    // Settings open (one probe, shared); a failed check leaves the rows out.
    void checkClis().catch(() => undefined);
    return off;
  }, []);
  return <CliSignInRowsView clis={clis} onOpen={onOpen} />;
}
