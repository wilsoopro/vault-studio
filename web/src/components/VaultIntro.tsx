/**
 * web/src/components/VaultIntro.tsx — the full-screen "vault door opening"
 * intro, once per browser session (wave 1, #1).
 *
 * The video is the built-in one from <repo>/assets/intro/, or the user's own
 * in <home>/intro/ (vault-open.webm/.mp4 + optional vault-open-poster.jpg),
 * which replaces it; served by GET /api/assets/intro/:file. If no video can
 * play, a short CSS-only door animation plays instead. Either way
 * the overlay fades into the app, and never blocks it for long: it is
 * dismissible (click, Skip, Esc/Enter/Space) and capped at MAX_MS.
 *
 * Policy (lib/intro.ts decideIntro): once per TAB via sessionStorage,
 * marked at START so a reload mid-intro does not replay it; ?intro=force
 * replays, ?intro=skip never shows it; prefers-reduced-motion skips the
 * visual. When the intro runs (visibly or silently) and `intro.runAutomations`
 * is not empty, the server is asked to start them (review m3: it allows one
 * burst per 10 minutes however many tabs ask), off the critical path; a
 * refusal is only logged.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { decideIntro, INTRO_PLAYED_KEY, introSources, type IntroDecision } from "../lib/intro";
import { api } from "../api/client";

/** The fade into the app. */
const FADE_MS = 400;
/** The CSS fallback's length (matches the keyframes in styles.css). */
const FALLBACK_MS = 1900;
/** Hard cap: a stalled video never holds the app hostage. */
const MAX_MS = 12_000;

type Phase = "loading" | "video" | "fallback" | "fading" | "done";

function readPlayed(): boolean {
  try {
    return window.sessionStorage.getItem(INTRO_PLAYED_KEY) === "1";
  } catch {
    return false;
  }
}
function markPlayed(): void {
  try {
    window.sessionStorage.setItem(INTRO_PLAYED_KEY, "1");
  } catch {
    /* storage blocked: it may replay on reload, which is harmless */
  }
}
function reducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function runFirstOpenAutomations(ids: readonly string[]): void {
  // The server reads the ids from config and applies the 10-minute window;
  // the list here only avoids a pointless call when nothing is configured.
  if (ids.length === 0) return;
  api
    .runIntroAutomations()
    .then((r) => {
      for (const f of r.failed) console.warn(`[vault-intro] automation ${f.id} did not start: ${f.error}`);
    })
    .catch((err: unknown) => {
      console.warn(`[vault-intro] intro automations did not start: ${err instanceof Error ? err.message : String(err)}`);
    });
}

export function VaultIntro({ runAutomations }: { runAutomations: readonly string[] }) {
  // Decided once, on first render, so later URL/storage changes do not flip it.
  const [decision] = useState<IntroDecision>(() => decideIntro({ search: window.location.search, played: readPlayed(), reducedMotion: reducedMotion() }));
  const [phase, setPhase] = useState<Phase>(decision === "play" ? "loading" : "done");
  const [media, setMedia] = useState<ReturnType<typeof introSources>>({ sources: [], poster: undefined });
  const finished = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const autoIds = useRef(runAutomations);

  function finish(): void {
    if (finished.current) return;
    finished.current = true;
    runFirstOpenAutomations(autoIds.current);
    setPhase("fading");
    window.setTimeout(() => setPhase("done"), FADE_MS);
  }

  useEffect(() => {
    if (decision === "off") return;
    markPlayed();
    if (decision === "silent") {
      finished.current = true;
      runFirstOpenAutomations(autoIds.current);
      return;
    }
    let cancelled = false;
    const cap = window.setTimeout(finish, MAX_MS);
    api
      .getIntroManifest()
      .then((m) => introSources(m))
      .catch(() => introSources({ webm: false, mp4: false, poster: false }))
      .then((found) => {
        if (cancelled || finished.current) return;
        setMedia(found);
        setPhase(found.sources.length > 0 ? "video" : "fallback");
      });
    return () => {
      cancelled = true;
      window.clearTimeout(cap);
    };
    // decision is fixed for the component's life; finish is stable via refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (phase !== "fallback") return;
    const t = window.setTimeout(finish, FALLBACK_MS);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  useEffect(() => {
    if (phase === "loading" || phase === "video" || phase === "fallback") rootRef.current?.focus();
  }, [phase]);

  if (phase === "done") return null;

  function onKey(e: KeyboardEvent<HTMLDivElement>): void {
    if (e.key === "Escape" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      finish();
    }
  }

  return (
    <div
      ref={rootRef}
      className="vs-intro"
      data-testid="vault-intro"
      data-phase={phase}
      role="dialog"
      aria-modal="true"
      aria-label="Opening Vault Studio"
      tabIndex={-1}
      onClick={finish}
      onKeyDown={onKey}
    >
      {phase !== "fallback" && media.sources.length > 0 && (
        <video className="vs-intro-video" autoPlay muted playsInline preload="auto" poster={media.poster} onEnded={finish} onError={() => setPhase("fallback")} aria-hidden="true">
          {media.sources.map((s, i) => (
            // A <source> load failure fires on the source, not the video: the
            // last one failing means nothing can play, so fall back.
            <source key={s.src} src={s.src} type={s.type} onError={i === media.sources.length - 1 ? () => setPhase("fallback") : undefined} />
          ))}
        </video>
      )}
      {phase === "fallback" && (
        <div className="vs-intro-door" aria-hidden="true">
          <div className="vs-intro-door-ring" />
          <div className="vs-intro-door-wheel">
            <span />
            <span />
          </div>
          <div className="vs-intro-door-hub" />
        </div>
      )}
      {phase !== "fading" && (
        <button
          type="button"
          className="vs-intro-skip"
          data-testid="vault-intro-skip"
          onClick={(e) => {
            e.stopPropagation();
            finish();
          }}
        >
          Skip intro
        </button>
      )}
    </div>
  );
}
