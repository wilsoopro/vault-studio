/**
 * web/src/components/useSetupFacts.ts — reads the real setup state the
 * Settings ticks and the Home "Setup X of 5" bar count from: the server's
 * setup status and the MCP server list. Read again when the saved config
 * changes, when the setup wizard closes, and on refresh(). `loaded` stays
 * false until the first read ends, so nothing flashes as "not done".
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { SetupStatus } from "@shared/types";
import { api } from "../api/client";
import { useStore } from "../store";
import { setupFactsFrom, type SetupFacts } from "../lib/settings-layout";

export function useSetupFacts(): { facts: SetupFacts; loaded: boolean; refresh: () => void } {
  const config = useStore((s) => s.config);
  const setupOpen = useStore((s) => s.setupOpen);
  const [status, setStatus] = useState<SetupStatus | undefined>();
  const [servers, setServers] = useState<{ enabled: boolean }[] | undefined>();
  const [loaded, setLoaded] = useState(false);
  const [tick, setTick] = useState(0);
  // Only the newest read may land (a save right after a tab switch).
  const seq = useRef(0);

  useEffect(() => {
    if (setupOpen) return;
    const mine = ++seq.current;
    // A failed read leaves that part unknown, which counts as not done.
    void Promise.all([
      api.getSetupStatus().catch(() => undefined),
      api.listMcpServers().catch(() => undefined),
    ]).then(([nextStatus, nextServers]) => {
      if (mine !== seq.current) return;
      setStatus(nextStatus);
      setServers(nextServers);
      setLoaded(true);
    });
  }, [config, setupOpen, tick]);

  const refresh = useCallback(() => setTick((n) => n + 1), []);
  return { facts: setupFactsFrom(status, config?.approvalDefault, servers), loaded, refresh };
}
