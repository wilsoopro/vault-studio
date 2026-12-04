/**
 * web/src/components/AppCard.tsx — wave 9: the App icon lookup and the Home
 * card for one App (see lib/apps.ts). Pure render code (no API calls) so it
 * is unit-tested with react-dom/server; the hooks that fetch live in Apps.tsx.
 *
 * Icons: a plugin names a Phosphor icon (`nav.icon`). Only the names in
 * APP_ICONS below are bundled; importing every Phosphor icon by name would
 * pull ~1,500 components into the app and defeat tree-shaking. An unknown or
 * missing name gets the generic AppWindow icon. The name is only ever a
 * lookup key, never markup.
 */
import type { ComponentType } from "react";
import {
  AppWindow,
  Bank,
  Brain,
  Briefcase,
  Bug,
  Calendar,
  ChartBar,
  ChartLine,
  ChartLineUp,
  Coins,
  Cpu,
  CurrencyBtc,
  CurrencyDollar,
  Database,
  Desktop,
  Flask,
  Gauge,
  Globe,
  Heartbeat,
  Key,
  Lock,
  LockKey,
  Notebook,
  Package,
  PuzzlePiece,
  Robot,
  RocketLaunch,
  Shield,
  ShieldCheck,
  Terminal,
  TrendUp,
  Wallet,
  Wrench,
  type IconProps,
} from "@phosphor-icons/react";
import type { PluginInfo } from "../api/client";
import { SUMMARY_STATE_LABEL, type AppCardStatus } from "../lib/apps";

export const APP_ICONS: Readonly<Record<string, ComponentType<IconProps>>> = {
  AppWindow,
  Bank,
  Brain,
  Briefcase,
  Bug,
  Calendar,
  ChartBar,
  ChartLine,
  ChartLineUp,
  Coins,
  Cpu,
  CurrencyBtc,
  CurrencyDollar,
  Database,
  Desktop,
  Flask,
  Gauge,
  Globe,
  Heartbeat,
  Key,
  Lock,
  LockKey,
  Notebook,
  Package,
  PuzzlePiece,
  Robot,
  RocketLaunch,
  Shield,
  ShieldCheck,
  Terminal,
  TrendUp,
  Wallet,
  Wrench,
};

/** The icon component for a plugin's `nav.icon`, with the generic fallback. */
export function appIcon(name: string | undefined): ComponentType<IconProps> {
  return (name !== undefined && Object.hasOwn(APP_ICONS, name) ? APP_ICONS[name] : undefined) ?? AppWindow;
}

export function AppIcon({ name }: { name: string | undefined }) {
  const Icon = appIcon(name);
  return <Icon aria-hidden="true" />;
}

/** A small Home card: icon, title, the state word and headline; click opens the app. */
export function AppCard({ app, status, onOpen }: { app: PluginInfo; status: AppCardStatus; onOpen: () => void }) {
  const state = status.kind === "summary" ? status.summary.state : undefined;
  const word = state ? SUMMARY_STATE_LABEL[state] : "";
  const headline = status.kind === "summary" ? status.summary.headline : status.kind === "loading" ? "Checking…" : "Open the app";
  const detail = status.kind === "summary" ? status.summary.detail : undefined;
  return (
    <button
      type="button"
      className="vs-card vs-app-card"
      data-testid={`home-app-${app.id}`}
      data-state={state ?? status.kind}
      title={detail}
      aria-label={`${app.title}${word ? `: ${word}` : ""}. ${headline}. Open the app`}
      onClick={onOpen}
    >
      <span className="vs-app-card-head">
        <span className="vs-app-card-icon" aria-hidden="true">
          <AppIcon name={app.nav?.icon} />
        </span>
        <span className="vs-app-card-title">{app.title}</span>
        {word && <span className="vs-app-card-state">{word}</span>}
      </span>
      <span className="vs-app-card-headline">{headline}</span>
    </button>
  );
}
