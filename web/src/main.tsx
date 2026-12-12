/**
 * web/src/main.tsx — mount the SPA.
 *
 * When the URL carries ?e2e, a tiny programmatic hook is exposed on window so
 * the Playwright suite can drive a short-duration YOLO grant (to exercise the
 * countdown's auto-expiry quickly). It is NOT present in normal use.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { useStore } from "./store";
import { applyTheme } from "./lib/theme";
import "./styles.css";
import "./styles/connections.css";
import "./styles/desktop-apps.css";
import "./styles/inbox-setup.css";
import "./styles/tools-board.css";
import "./styles/settings-tabs.css";
import "./styles/calendar-hub.css";

if (new URLSearchParams(window.location.search).has("e2e")) {
  (window as unknown as { __vaultStudioTest?: unknown }).__vaultStudioTest = {
    activateYolo: (sec: number) => useStore.getState().activateYolo(sec),
    stopYolo: () => useStore.getState().stopYolo(),
  };
}

const root = document.getElementById("root");
if (!root) throw new Error("missing #root element");
// ui-themes: apply the resolved theme (stored choice, else the OS preference)
// BEFORE the first render, so a light-theme user never sees a dark flash.
applyTheme(document.documentElement, useStore.getState().theme);
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
