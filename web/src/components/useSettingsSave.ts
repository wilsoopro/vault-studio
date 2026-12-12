/**
 * web/src/components/useSettingsSave.ts — how a form joins the one sticky
 * Save in Settings (lib/settings-save.ts). Inside Settings the hook reports
 * the form's unsaved state and its save to the registry and answers true: the
 * form then hides its own Save button. Anywhere else (the Connections page)
 * there is no registry, the hook answers false and the form keeps its button.
 */
import { createContext, useContext, useEffect, useRef } from "react";
import type { SaveFn, SaveRegistry } from "../lib/settings-save";

export const SettingsSaveContext = createContext<SaveRegistry | undefined>(undefined);

export function useSettingsSave(id: string, dirty: boolean, save: SaveFn): boolean {
  const registry = useContext(SettingsSaveContext);
  // The newest save (it closes over the form's current values), set after each render.
  const latest = useRef(save);
  useEffect(() => {
    latest.current = save;
  });
  useEffect(() => {
    registry?.report(id, dirty, () => latest.current());
  }, [registry, id, dirty]);
  // Leaving Settings (or the form unmounting) drops the form from the Save.
  useEffect(() => {
    if (!registry) return;
    return () => registry.report(id, false, undefined);
  }, [registry, id]);
  return registry !== undefined;
}
