/**
 * web/src/components/useSettingsFocus.ts — edition 3 polish: when Settings
 * opens with settingsFocus set to this section (store.openSettingsAt), scroll
 * the section to the top of the Settings card.
 *
 * The sections above it (folders, providers, MCP…) load their data after the
 * card opens and push it down, so the scroll is repeated while the content
 * keeps growing, for at most SETTLE_MS, and stops as soon as the user scrolls
 * by hand. The focus is then cleared so a later plain open lands at the top.
 */
import { useEffect, type RefObject } from "react";
import { useStore, type SettingsFocus } from "../store";

const SETTLE_MS = 2000;

export function useSettingsFocus(section: SettingsFocus, ref: RefObject<HTMLElement | null>): void {
  const focus = useStore((s) => s.settingsFocus);
  const clearOverlayFocus = useStore((s) => s.clearOverlayFocus);
  useEffect(() => {
    const el = ref.current;
    if (focus !== section || !el) return;
    const scroll = () => el.scrollIntoView?.({ block: "start" });
    scroll();
    // The card itself has a fixed height; it is the sections around this one
    // that grow as they load, so watch those.
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(scroll) : undefined;
    for (const sib of Array.from(el.parentElement?.children ?? [])) ro?.observe(sib);
    // A target nested inside a section (the Vault Brain folders): the sections
    // around its own section are the ones that grow, so watch those too.
    for (const sib of Array.from(el.parentElement?.parentElement?.children ?? [])) ro?.observe(sib);
    let done = false;
    const stop = () => {
      if (done) return;
      done = true;
      ro?.disconnect();
      window.clearTimeout(timer);
      for (const ev of ["wheel", "touchstart", "keydown"] as const) window.removeEventListener(ev, stop, true);
      clearOverlayFocus();
    };
    for (const ev of ["wheel", "touchstart", "keydown"] as const) window.addEventListener(ev, stop, true);
    const timer = window.setTimeout(stop, SETTLE_MS);
    // Settings closed before it settled: the same stop, so a later plain open lands at the top.
    return stop;
  }, [focus, section, ref, clearOverlayFocus]);
}
