/**
 * web/src/components/useJarvisPrefs.ts — this browser's Voice commands
 * switches (lib/jarvis.ts), kept current when Settings changes them. `orb`
 * is the main switch: while it is off the menu, the palette, the top-bar
 * button, the hotkey, the open event and the page itself all stay off.
 */
import { useEffect, useState } from "react";
import { JARVIS_PREFS_EVENT, readJarvisPrefs, type JarvisPrefs } from "../lib/jarvis";

export function useJarvisPrefs(): JarvisPrefs {
  const [prefs, setPrefs] = useState(readJarvisPrefs);
  useEffect(() => {
    const onPrefs = () => setPrefs(readJarvisPrefs());
    window.addEventListener(JARVIS_PREFS_EVENT, onPrefs);
    return () => window.removeEventListener(JARVIS_PREFS_EVENT, onPrefs);
  }, []);
  return prefs;
}
