/**
 * server/money/plugin.d.mts — types for plugin.mjs, the Money app (docs/MONEY.md).
 *
 * plugin.mjs stays plain JavaScript so its code matches the app's earlier data-home copy line for
 * line; this file lets server/money/builtin.ts import it under strict TypeScript.
 */
import type { Router } from "express";

export interface MoneyOptions {
  /** Studio's data home. The encrypted vault lives in <home>/money/. */
  home: string;
  binder?: { type: string };
  now?: () => number;
  kdf?: object;
  recoveryKdf?: object;
  today?: () => string;
  fetchImpl?: typeof fetch;
}

export interface MoneyApp {
  id: "money";
  title: string;
  nav: { section: "Apps"; icon: string; order: number };
  mount(router: Router): void;
  panel(): string;
  summary(): unknown;
  /** Stops the auto-lock sweep timer. */
  stop(): void;
  _test: Record<string, unknown>;
}

export function createMoney(opts: MoneyOptions): MoneyApp;
