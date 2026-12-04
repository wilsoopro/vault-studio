/** Installed-browser discovery and argv for the desktop app window. No downloads, no shell. */
import path from "node:path";

export interface BrowserChoice { name: "edge" | "chrome"; exe: string }

export function browserCandidates(env: NodeJS.ProcessEnv): BrowserChoice[] {
  const roots = [env["ProgramFiles"], env["ProgramFiles(x86)"], env["LOCALAPPDATA"]].filter((v): v is string => !!v);
  const out: BrowserChoice[] = [];
  for (const [name, rel] of [
    ["edge", path.win32.join("Microsoft", "Edge", "Application", "msedge.exe")],
    ["chrome", path.win32.join("Google", "Chrome", "Application", "chrome.exe")],
  ] as const) {
    for (const r of roots) out.push({ name, exe: path.win32.join(r, rel) });
  }
  return out;
}

/** First installed Edge, else Chrome; undefined means print a manual URL. */
export function findBrowser(env: NodeJS.ProcessEnv, exists: (p: string) => boolean): BrowserChoice | undefined {
  return browserCandidates(env).find((c) => exists(c.exe));
}

/** Separate argv entries (spawn shell:false). Dedicated profile keeps the user's own browser profile out. */
export function browserArgv(url: string, profileDir: string): string[] {
  const u = new URL(url);
  if (u.protocol !== "http:" || u.hostname !== "127.0.0.1") throw new Error("Refusing to open a non-loopback URL.");
  return [`--app=${u.href}`, `--user-data-dir=${profileDir}`, "--no-first-run", "--no-default-browser-check"];
}
