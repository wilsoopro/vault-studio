/**
 * web/src/components/CommandLine.tsx — a command the USER runs in their own
 * terminal, with a Copy button, and the shared status chip. Moved out of
 * pages/Connections.tsx so Settings can use them too (Connections re-exports).
 */
import { useState } from "react";
import { Copy } from "@phosphor-icons/react";
import type { ConnectionState } from "../lib/connections";

export function StatusLabel({ state }: { state: ConnectionState }) {
  return <span className="vs-connection-status" data-tone={state.tone}>{state.label}</span>;
}

export function CommandLine({ command }: { command: string }) {
  const [notice, setNotice] = useState("");
  return <div className="vs-command-line">
    <code>{command}</code>
    <button type="button" className="vs-btn vs-btn-ghost" aria-label={`Copy ${command}`} onClick={() => {
      if (!navigator.clipboard) { setNotice("Select the command to copy it."); return; }
      void navigator.clipboard.writeText(command).then(() => setNotice("Copied"), () => setNotice("Copy failed. Select the command instead."));
    }}><Copy size={16} aria-hidden="true" /> Copy</button>
    {notice && <span className="vs-command-notice" role="status">{notice}</span>}
  </div>;
}
