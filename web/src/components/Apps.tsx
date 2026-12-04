/**
 * web/src/components/Apps.tsx — wave 9: the data hooks the navigation rail
 * and Home share for plugins listed as Apps (see lib/apps.ts). The icon
 * lookup and the card markup live in AppCard.tsx.
 */
import { useEffect, useState } from "react";
import { api, type PluginInfo } from "../api/client";
import { navApps, summaryStatus, type AppCardStatus } from "../lib/apps";
import { AppCard } from "./AppCard";

export { AppIcon } from "./AppCard";

/** The Apps, loaded once per mount (undefined while loading; [] on failure). */
export function useApps(): PluginInfo[] | undefined {
  const [apps, setApps] = useState<PluginInfo[] | undefined>();
  useEffect(() => {
    let live = true;
    api
      .getPlugins()
      .then((r) => live && setApps(navApps(r.plugins)))
      .catch(() => live && setApps([]));
    return () => {
      live = false;
    };
  }, []);
  return apps;
}

/** One app's summary, fetched lazily; "none" for a plugin without one. */
export function useAppStatus(app: PluginInfo): AppCardStatus {
  const [status, setStatus] = useState<AppCardStatus>(app.hasSummary ? { kind: "loading" } : { kind: "none" });
  useEffect(() => {
    if (!app.hasSummary) return;
    let live = true;
    api
      .getPluginSummary(app.id)
      .then((s) => live && setStatus(summaryStatus(s)))
      .catch(() => live && setStatus(summaryStatus(null)));
    return () => {
      live = false;
    };
  }, [app.id, app.hasSummary]);
  return status;
}

/** Home's card for one app, with its own lazily fetched status. */
export function HomeAppCard({ app, onOpen }: { app: PluginInfo; onOpen: () => void }) {
  return <AppCard app={app} status={useAppStatus(app)} onOpen={onOpen} />;
}
