/**
 * web/src/components/SetupProgressBar.tsx — Home: "Setup X of 5", counted
 * from real state (useSetupFacts), until all five setup steps are done.
 * One click opens the setup wizard. Nothing shows before the first read ends.
 */
import { useStore } from "../store";
import { setupProgress } from "../lib/settings-layout";
import { SetupProgressBarView } from "./SettingsChrome";
import { useSetupFacts } from "./useSetupFacts";

export function SetupProgressBar() {
  const openSetup = useStore((s) => s.openSetup);
  const { facts, loaded } = useSetupFacts();
  if (!loaded) return null;
  return <SetupProgressBarView progress={setupProgress(facts)} onOpen={openSetup} />;
}
