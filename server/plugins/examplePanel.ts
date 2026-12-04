/**
 * server/plugins/examplePanel.ts — the one example panel shipped in phase 1.
 *
 * It demonstrates the plugin contract: a catalogue entry plus a mounted route
 * that returns JSON the web host can render, and (wave 9) a `nav` entry plus
 * a `summary()` so it shows in the Apps group and on Home. Keep it
 * dependency-free and side-effect-free so it is a safe copy-paste starting
 * point.
 */
import type { PanelPlugin } from "./api.js";

/** Pure data the example panel serves (also handy to unit-test). */
export function examplePanelData(): { message: string; items: string[] } {
  return {
    message: "Hello from the example panel. Copy this file to build your own.",
    items: ["sessions", "tools", "agents"],
  };
}

export const examplePanel: PanelPlugin = {
  id: "example",
  title: "Example Panel",
  source: "builtin",
  // Wave 9: listed in the navigation rail's Apps group (last: a high order)
  // with a Phosphor icon by name, and a status line for its Home card.
  nav: { section: "Apps", icon: "PuzzlePiece", order: 1000 },
  summary() {
    return { state: "ok", headline: "The example app is loaded.", detail: `${examplePanelData().items.length} demo items.` };
  },
  mount(router) {
    router.get("/data", (_req, res) => {
      res.json(examplePanelData());
    });
  },
  // Wave 1 (F1): a panel page for the Panels view. Static and script-free;
  // see e2e/fixtures/plugins/hello/plugin.mjs for one that fetches its data
  // through the host bridge.
  panel() {
    const { message, items } = examplePanelData();
    return (
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Example Panel</title>` +
      `<style>body{margin:0;padding:20px;font:14px/1.5 system-ui,sans-serif}</style></head>` +
      `<body><h1 style="font-size:20px;margin:0 0 8px">Example Panel</h1><p>${message}</p>` +
      `<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul></body></html>`
    );
  },
};
