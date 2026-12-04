/**
 * server/money/builtin.ts — Money as a built-in Studio app (docs/MONEY.md).
 *
 * Wraps plugin.mjs as a PanelPlugin with source "builtin". createApp registers it before the
 * data-home loader runs, so an older <home>/plugins/money copy is refused before it is imported
 * and only one Money instance ever touches <home>/money/vault.json.
 */
import type { PanelPlugin } from "../plugins/api.js";
import { createMoney } from "./plugin.mjs";

export function createBuiltinMoney(home: string): { plugin: PanelPlugin; stop: () => void } {
  const m = createMoney({ home });
  const plugin: PanelPlugin = {
    id: m.id,
    title: m.title,
    nav: m.nav,
    source: "builtin",
    mount: (r) => m.mount(r),
    panel: () => m.panel(),
    summary: () => m.summary(),
  };
  return { plugin, stop: () => m.stop() };
}
