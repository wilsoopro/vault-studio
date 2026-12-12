/**
 * web/src/pages/Jarvis.tsx — Edition 3 (B): the J.A.R.V.I.S HUD, ported from
 * the desktop agent's hud/{index.html, hud.js, hud.css} into Vault Studio.
 *
 * Same look and layout as the original: the boot log, the top bar (brand,
 * clock, telemetry), the arc-reactor orb canvas with its status line, the
 * conversation feed and the command bar (mic, command box, voice / wake
 * toggles). Added for Studio: the desktop agent chip, and a side panel with
 * the command list and the recent log. The fetches to javas.py's :8765 are
 * replaced by /api/jarvis/* (server/jarvis.ts).
 *
 * Voice runs IN THE BROWSER, as in hud.js: Web Speech recognition (push to
 * talk on the mic, or the always-listening wake toggle) and speechSynthesis
 * for spoken replies. Where recognition is missing (Firefox) the mic is
 * disabled and the bar says so; typing always works. This replaces the
 * desktop agent's System.Speech voice.
 *
 * Rendered two ways: the `jarvis` view (JarvisPage) and the overlay the
 * floating orb, Ctrl+Alt+J or a `vs:jarvis-open` event opens
 * (components/JarvisHost.tsx). Reduced motion: the orb draws one still frame,
 * the boot screen is skipped and CSS animations are off.
 */
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { api, type JarvisIntentView, type JarvisLogEntry, type JarvisResult, type JarvisStatus } from "../api/client";
import { isAppView } from "../lib/views";
import {
  DESKTOP_OFFLINE_TEXT,
  DESKTOP_ONLINE_TEXT,
  VOICE_MISSING,
  desktopOnlyIntent,
  readJarvisPrefs,
  safeOpenUrl,
  speechRecognition,
  stripWakeWord,
  JARVIS_PREFS_EVENT,
  type SpeechRec,
} from "../lib/jarvis";
import { useStore } from "../store";
import { SectionIntro } from "../components/SectionIntro";
import "../styles/jarvis.css";

type OrbState = "idle" | "listening" | "thinking" | "speaking";
const STATUS_TEXT: Record<OrbState, string> = { idle: "standing by", listening: "listening", thinking: "processing", speaking: "responding" };
const TARGETS: Record<OrbState, number> = { idle: 0.25, listening: 0.85, thinking: 0.6, speaking: 1.0 };
/** The optional backdrop video follows the orb: it speeds up while JARVIS listens, thinks or speaks. */
const BACKDROP_RATE: Record<OrbState, number> = { idle: 0.6, listening: 1.0, thinking: 1.5, speaking: 1.2 };

const reducedMotion = (): boolean => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The orb — the arc-reactor core (hud.js `orb`). States: idle, listening,
 * thinking, speaking. Pure canvas 2D, intensity-driven so state changes ease
 * in. With reduced motion it draws one still frame per state change.
 */
function useOrb(ref: RefObject<HTMLCanvasElement | null>, state: OrbState): void {
  const stateRef = useRef(state);
  stateRef.current = state;
  const redraw = useRef<(() => void) | null>(null);
  useEffect(() => {
    const cv = ref.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;
    const CX = cv.width / 2;
    const CY = cv.height / 2;
    const still = reducedMotion();
    let intensity = TARGETS[stateRef.current];
    let hueShift = 0;
    let t = 0;
    let raf = 0;

    const ring = (r: number, width: number, alpha: number, color: string) => {
      ctx.beginPath();
      ctx.arc(CX, CY, r, 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = width;
      ctx.stroke();
      ctx.globalAlpha = 1;
    };
    const arc = (r: number, start: number, span: number, width: number, alpha: number, color: string) => {
      ctx.beginPath();
      ctx.arc(CX, CY, r, start, start + span);
      ctx.strokeStyle = color;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = width;
      ctx.lineCap = "round";
      ctx.stroke();
      ctx.globalAlpha = 1;
    };

    function draw(): void {
      const st = stateRef.current;
      const target = TARGETS[st];
      if (still) {
        intensity = target;
        hueShift = st === "listening" ? 1 : 0;
      } else {
        t += 0.016;
        intensity += (target - intensity) * 0.06;
        hueShift += ((st === "listening" ? 1 : 0) - hueShift) * 0.08;
      }
      const teal = `rgba(${55 + 200 * hueShift}, ${230 - 137 * hueShift}, ${216 - 108 * hueShift}, 1)`;
      const R = cv!.width * 0.3;
      const pulse = 1 + Math.sin(t * (2 + intensity * 4)) * 0.02 * (0.5 + intensity);
      ctx!.clearRect(0, 0, cv!.width, cv!.height);

      // Core glow
      const g = ctx!.createRadialGradient(CX, CY, 0, CX, CY, R * 1.35);
      g.addColorStop(0, `rgba(55, 230, 216, ${0.22 + 0.5 * intensity})`);
      g.addColorStop(0.4, `rgba(55, 230, 216, ${0.08 + 0.18 * intensity})`);
      g.addColorStop(1, "rgba(55, 230, 216, 0)");
      ctx!.fillStyle = g;
      ctx!.fillRect(0, 0, cv!.width, cv!.height);

      // Static structure rings
      ring(R * pulse, 2.5, 0.85, teal);
      ring(R * 0.82, 1, 0.3, teal);
      ring(R * 0.62, 1, 0.22, teal);
      ring(R * 1.18, 1, 0.18, teal);

      // Rotating gauge arcs — speed scales with intensity
      const s1 = t * (0.5 + intensity * 1.6);
      arc(R * 1.1, s1, 1.1, 3, 0.55 + 0.35 * intensity, teal);
      arc(R * 1.1, s1 + Math.PI, 0.6, 3, 0.35 + 0.3 * intensity, teal);
      arc(R * 0.9, -s1 * 1.4, 1.9, 2, 0.35, teal);
      arc(R * 1.28, s1 * 0.6, 0.35, 2, 0.3, "rgba(255, 179, 71, 0.9)");

      // Tick marks
      for (let i = 0; i < 36; i++) {
        const a = (i / 36) * Math.PI * 2 + t * 0.1;
        const inner = R * 1.36;
        const outer = R * (1.36 + (i % 3 === 0 ? 0.045 : 0.02));
        ctx!.beginPath();
        ctx!.moveTo(CX + Math.cos(a) * inner, CY + Math.sin(a) * inner);
        ctx!.lineTo(CX + Math.cos(a) * outer, CY + Math.sin(a) * outer);
        ctx!.strokeStyle = teal;
        ctx!.globalAlpha = 0.25;
        ctx!.lineWidth = 1;
        ctx!.stroke();
        ctx!.globalAlpha = 1;
      }

      // Speaking waveform across the core
      if (intensity > 0.4) {
        ctx!.beginPath();
        const W = R * 1.1;
        for (let x = -W; x <= W; x += 4) {
          const damp = 1 - Math.abs(x) / W;
          const y = Math.sin(x * 0.05 + t * (6 + intensity * 6)) * 18 * damp * (intensity - 0.35);
          if (x === -W) ctx!.moveTo(CX + x, CY + y);
          else ctx!.lineTo(CX + x, CY + y);
        }
        ctx!.strokeStyle = teal;
        ctx!.globalAlpha = 0.5 * intensity;
        ctx!.lineWidth = 2;
        ctx!.stroke();
        ctx!.globalAlpha = 1;
      }
    }

    function frame(): void {
      draw();
      raf = requestAnimationFrame(frame);
    }
    if (still) {
      draw();
      redraw.current = draw;
    } else {
      raf = requestAnimationFrame(frame);
    }
    return () => {
      cancelAnimationFrame(raf);
      redraw.current = null;
    };
  }, [ref]);
  // Reduced motion: one still frame per state change.
  useEffect(() => {
    redraw.current?.();
  }, [state]);
}

/* --------------------------------------------------------------------------
 * Voice out — browser speechSynthesis (hud.js). Voice picked once: the
 * JARVIS register is British male first (Edge's "Ryan" / "Thomas" neural
 * en-GB voices), then any en-GB "Natural", any en-GB, then any English.
 * ------------------------------------------------------------------------ */

let chosenVoice: SpeechSynthesisVoice | null = null;
function pickVoice(): void {
  if (typeof speechSynthesis === "undefined") return;
  const voices = speechSynthesis.getVoices();
  if (!voices.length) return;
  chosenVoice =
    voices.find((v) => /Ryan/i.test(v.name) && v.lang === "en-GB") ??
    voices.find((v) => /Thomas/i.test(v.name) && v.lang === "en-GB") ??
    voices.find((v) => /Natural/i.test(v.name) && v.lang === "en-GB") ??
    voices.find((v) => v.lang === "en-GB") ??
    voices.find((v) => /Natural/i.test(v.name) && v.lang.startsWith("en")) ??
    voices.find((v) => v.lang.startsWith("en")) ??
    null;
}

const hasSynthesis = (): boolean => typeof window !== "undefined" && "speechSynthesis" in window;

function speak(text: string, onState: (s: OrbState) => void): void {
  if (!hasSynthesis()) return;
  try {
    if (!chosenVoice) pickVoice();
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text.slice(0, 600));
    if (chosenVoice) u.voice = chosenVoice;
    u.rate = 1.0;
    u.pitch = 0.88;
    u.onstart = () => onState("speaking");
    u.onend = () => onState("idle");
    u.onerror = () => onState("idle");
    speechSynthesis.speak(u);
  } catch {
    /* no voice output in this browser; the feed has the text */
  }
}

/** The boot screen plays once per page load (and never with reduced motion). */
let bootedThisPage = false;
const BOOT_HOLD_MS = 1600;
const BOOT_LINE_MS = 110;

interface MsgExtras {
  /** "I read that as ..." (the understanding tier chose a known command). */
  understood?: string;
  /** The steps of a plan waiting for a signature. */
  steps?: string[];
  /** Known command phrases, shown as buttons that run them. */
  suggestions?: string[];
  /** The signing gate is armed for this message: show Confirm / Cancel. */
  confirm?: boolean;
  /** The text is the model's own sentence. */
  ai?: boolean;
}
interface Msg extends MsgExtras {
  id: number;
  text: string;
  cls: string;
  link?: string;
}

/** A suggestion as a runnable command: "search for ..." needs the user's detail, so it is typed, not run. */
const needsDetail = (phrase: string): boolean => phrase.endsWith(" ...");

const greetingPart = (): string => {
  const h = new Date().getHours();
  return h < 12 ? "morning" : h < 18 ? "afternoon" : "evening";
};

export interface JarvisHudProps {
  /** Rendered as the overlay (shows a close button; navigating closes it). */
  overlay?: boolean;
  onClose?: () => void;
}

/** The HUD itself, shared by the view and the overlay. */
export function JarvisHud({ overlay = false, onClose }: JarvisHudProps) {
  const setView = useStore((s) => s.setView);
  const displayName = useStore((s) => s.config?.displayName ?? null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  // Polish fix 4b: the command bar's height as --jh-bar-h on the HUD, so the
  // side panel (styles/jarvis.css, phone width) reserves room for it.
  const barRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const bar = barRef.current;
    const hud = bar?.parentElement;
    if (!bar || !hud) return;
    const measure = () => hud.style.setProperty("--jh-bar-h", `${Math.ceil(bar.getBoundingClientRect().height)}px`);
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : undefined;
    ro?.observe(bar);
    return () => ro?.disconnect();
  }, []);
  const [orbState, setOrbState] = useState<OrbState>("idle");
  useOrb(canvasRef, orbState);

  // The user's own backdrop (<home>/jarvis/backdrop.{webm,mp4,jpg}); absent = the built-in navy field and glow.
  const [backdrop, setBackdrop] = useState<{ webm: boolean; mp4: boolean; poster: boolean } | null>(null);
  const backdropRef = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    let live = true;
    api.jarvisBackdrop().then((m) => { if (live && (m.webm || m.mp4 || m.poster)) setBackdrop(m); }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  useEffect(() => {
    const v = backdropRef.current;
    if (v) v.playbackRate = BACKDROP_RATE[orbState];
  }, [orbState, backdrop]);

  const [prefs, setPrefs] = useState(readJarvisPrefs);
  useEffect(() => {
    const on = () => setPrefs(readJarvisPrefs());
    window.addEventListener(JARVIS_PREFS_EVENT, on);
    return () => window.removeEventListener(JARVIS_PREFS_EVENT, on);
  }, []);
  const SR = speechRecognition();
  const voiceIn = prefs.voice && SR !== null;
  const [voiceOut, setVoiceOut] = useState(() => prefs.voice && hasSynthesis());
  const voiceOutRef = useRef(voiceOut);
  voiceOutRef.current = voiceOut && prefs.voice;
  const [wake, setWake] = useState(false);
  const [listening, setListening] = useState(false);

  const [msgs, setMsgs] = useState<Msg[]>([]);
  const nextId = useRef(1);
  const addMsg = useCallback((text: string, cls: string, link?: string, extras: MsgExtras = {}) => {
    // Only the newest message can hold a live Confirm / Cancel.
    setMsgs((m) => [...m.slice(-199).map((x) => (x.confirm ? { ...x, confirm: false } : x)), { id: nextId.current++, text, cls, ...(link ? { link } : {}), ...extras }]);
  }, []);
  useEffect(() => {
    const f = feedRef.current;
    if (f) f.scrollTop = f.scrollHeight;
  }, [msgs]);

  const [status, setStatus] = useState<JarvisStatus | null>(null);
  const [linkUp, setLinkUp] = useState<boolean | null>(null);
  const [intents, setIntents] = useState<JarvisIntentView[]>([]);
  const [log, setLog] = useState<JarvisLogEntry[]>([]);
  const refreshStatus = useCallback(async (): Promise<JarvisStatus | null> => {
    try {
      const s = await api.jarvisStatus();
      setStatus(s);
      setLinkUp(true);
      return s;
    } catch {
      setLinkUp(false);
      return null;
    }
  }, []);
  const refreshLists = useCallback(() => {
    api.jarvisActions().then((r) => setIntents(r.intents)).catch(() => undefined);
    api.jarvisLog().then(setLog).catch(() => undefined);
  }, []);

  const say = useCallback((text: string) => {
    if (voiceOutRef.current) speak(text, setOrbState);
  }, []);

  // Signing gate tokens (hud.js pendingToken): Studio's own, and the desktop agent's.
  const pendingToken = useRef<string | undefined>(undefined);
  const desktopToken = useRef<string | undefined>(undefined);
  const [clock, setClock] = useState("");
  useEffect(() => {
    const tick = () =>
      setClock(new Date().toLocaleString(undefined, { weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" }));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);

  const act = useCallback(
    (r: JarvisResult) => {
      if (r.navigate && isAppView(r.navigate)) {
        const v = r.navigate;
        // In the overlay, let the reply show for a moment, then reveal the view.
        if (overlay) setTimeout(() => { setView(v); onClose?.(); }, 700);
        else setView(v);
      }
      const url = safeOpenUrl(r.openUrl);
      if (url) window.open(url, "_blank", "noopener,noreferrer");
    },
    [overlay, onClose, setView],
  );

  const runCommand = useCallback(
    async (text: string, source: "text" | "voice" = "text") => {
      addMsg(text, "you");
      setOrbState("thinking");
      try {
        const reply = await api.jarvisCommand({
          text,
          source,
          ...(pendingToken.current ? { token: pendingToken.current } : {}),
          ...(desktopToken.current ? { desktopToken: desktopToken.current } : {}),
        });
        const r = reply.result;
        const msg = r.message || (r.ok ? "Done." : "That failed with no detail.");
        const extras: MsgExtras = {
          ...(r.understood ? { understood: r.understood } : {}),
          ...(r.steps && r.steps.length > 0 ? { steps: r.steps } : {}),
          ...(r.suggestions && r.suggestions.length > 0 ? { suggestions: r.suggestions.slice(0, 4) } : {}),
          ...(r.ai ? { ai: true } : {}),
        };
        if (r.needsConfirm) {
          pendingToken.current = r.token;
          desktopToken.current = r.desktopToken;
          addMsg(msg, "javas confirm", undefined, { ...extras, confirm: true });
          setOrbState("listening");
          say(msg);
          return;
        }
        pendingToken.current = undefined;
        desktopToken.current = undefined;
        const cls = r.ok ? "javas" : r.unsupported ? "javas desktop" : "javas err";
        addMsg(msg, cls, safeOpenUrl(r.openUrl) ?? undefined, extras);
        setOrbState("idle");
        say(r.ok || r.unsupported ? msg : `Problem. ${msg}`);
        act(r);
      } catch (err) {
        pendingToken.current = undefined;
        desktopToken.current = undefined;
        addMsg(`Vault Studio did not answer: ${(err as Error).message}`, "javas err");
        setOrbState("idle");
        setLinkUp(false);
      } finally {
        api.jarvisLog().then(setLog).catch(() => undefined);
      }
    },
    [addMsg, say, act],
  );
  // Polish fix 4a: a command typed (or spoken) before the greeting is held
  // and sent, in order, right after it, so "J.A.R.V.I.S online…" always
  // comes first; the boot screen lasts about BOOT_HOLD_MS.
  const greetedRef = useRef(false);
  const heldRef = useRef<{ text: string; source: "text" | "voice" }[]>([]);
  const runRef = useRef(runCommand);
  runRef.current = runCommand;
  const sendCommand = useCallback(async (text: string, source: "text" | "voice" = "text") => {
    if (!greetedRef.current) {
      heldRef.current.push({ text, source });
      return;
    }
    await runRef.current(text, source);
  }, []);
  const releaseHeld = useCallback(async () => {
    greetedRef.current = true;
    while (heldRef.current.length > 0) {
      const next = heldRef.current.shift()!;
      await runRef.current(next.text, next.source);
    }
  }, []);
  const sendRef = useRef(sendCommand);
  sendRef.current = sendCommand;

  /* ---- boot: theatrical but honest, each line reflects a real check ---- */
  const [booting, setBooting] = useState(() => !bootedThisPage && !reducedMotion());
  const [bootFading, setBootFading] = useState(false);
  const [bootLines, setBootLines] = useState<{ text: string; cls: string }[]>([]);
  useEffect(() => {
    let alive = true;
    const started = Date.now();
    const name = displayName ? `, ${displayName}` : "";
    const welcome = () => {
      addMsg(`Voice commands online. All systems nominal. What do you need${name}?`, "javas");
      say(`Voice commands online. All systems nominal. What do you need${name}?`);
      void releaseHeld();
    };
    void (async () => {
      const s = await refreshStatus();
      refreshLists();
      if (!alive) return;
      if (!booting) {
        welcome();
        return;
      }
      bootedThisPage = true;
      const lines: { text: string; cls: string }[] = [
        { text: "> initializing voice command core ...", cls: "ok" },
        { text: "> reactor visuals ................ ONLINE", cls: "ok" },
        s ? { text: "> command router ................. ONLINE", cls: "ok" } : { text: "> command router ................. NOT RESPONDING", cls: "warn" },
        s?.desktopAgent === "online"
          ? { text: "> desktop agent .................. ONLINE (Windows)", cls: "ok" }
          : { text: "> desktop agent .................. OFFLINE — launch/PowerShell need your Windows laptop", cls: "warn" },
        { text: `> command map .................... ${s ? `${s.actions} commands${s.source === "example" ? " (example set)" : ""}` : "unavailable"}`, cls: s ? "ok" : "warn" },
        voiceIn ? { text: "> speech recognition ............. READY", cls: "ok" } : { text: "> speech recognition ............. unavailable (typing works)", cls: "warn" },
        { text: hasSynthesis() ? "> neural voice ................... READY" : "> neural voice ................... unavailable", cls: "ok" },
        { text: `> all systems nominal. Good ${greetingPart()}${name}.`, cls: "ok" },
      ];
      for (const l of lines) {
        await new Promise((res) => setTimeout(res, BOOT_LINE_MS));
        if (!alive) return;
        setBootLines((b) => [...b, l]);
      }
      setTimeout(() => {
        if (!alive) return;
        setBootFading(true);
        welcome();
        inputRef.current?.focus();
        setTimeout(() => alive && setBooting(false), 900);
      }, Math.max(0, BOOT_HOLD_MS - (Date.now() - started)));
    })();
    const id = setInterval(() => void refreshStatus(), 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
    // Once per mount: the boot reads the state as it is when the HUD opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  /* ---- voice in: Web Speech recognition (hud.js) ---- */
  // mic button = push-to-talk, one utterance; wake toggle = continuous, acts
  // only on utterances that start with "jarvis" (or "javas").
  const pttRec = useRef<SpeechRec | null>(null);
  const wakeRec = useRef<SpeechRec | null>(null);
  const lang = typeof navigator !== "undefined" && navigator.language ? navigator.language : "en-US";

  const toggleMic = () => {
    if (!SR || !voiceIn) return;
    if (pttRec.current) {
      pttRec.current.stop();
      return;
    }
    const rec = new SR();
    rec.lang = lang;
    rec.continuous = false;
    rec.interimResults = false;
    rec.onresult = (e) => {
      const text = (e.results[0]?.[0]?.transcript ?? "").trim();
      if (text) void sendRef.current(stripWakeWord(text) ?? text.toLowerCase(), "voice");
    };
    const end = () => {
      pttRec.current = null;
      setListening(false);
      setOrbState((s) => (s === "listening" ? "idle" : s));
    };
    rec.onend = end;
    rec.onerror = end;
    pttRec.current = rec;
    setListening(true);
    setOrbState("listening");
    try {
      rec.start();
    } catch {
      end();
    }
  };

  useEffect(() => {
    if (!wake || !SR || !voiceIn) return;
    const rec = new SR();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = false;
    rec.onresult = (e) => {
      const last = e.results[e.results.length - 1];
      const cmd = stripWakeWord(last?.[0]?.transcript ?? "");
      if (cmd) void sendRef.current(cmd, "voice");
    };
    // Auto-restart: the online recognizer ends sessions on its own schedule.
    rec.onend = () => {
      if (wakeRec.current === rec) {
        try {
          rec.start();
        } catch {
          /* already running */
        }
      }
    };
    rec.onerror = () => undefined; // onend fires next and restarts
    wakeRec.current = rec;
    setOrbState("listening");
    try {
      rec.start();
    } catch {
      /* the browser refused (no mic permission); the toggle stays as a hint */
    }
    return () => {
      wakeRec.current = null;
      rec.onend = null;
      rec.stop();
      setOrbState("idle");
    };
  }, [wake, SR, voiceIn, lang]);

  useEffect(
    () => () => {
      pttRec.current?.stop();
      if (hasSynthesis()) speechSynthesis.cancel();
    },
    [],
  );

  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    const text = e.currentTarget.value.trim();
    if (!text) return;
    e.currentTarget.value = "";
    void sendCommand(text);
  };

  const online = status?.desktopAgent === "online";
  const voiceNote = !prefs.voice ? "Voice is off (Settings > Voice commands)." : SR === null ? VOICE_MISSING : null;

  return (
    <div className="jarvis-hud" data-testid="jarvis-hud" data-overlay={overlay ? "true" : "false"} data-backdrop={backdrop ? "true" : "false"}>
      {backdrop && (backdrop.webm || backdrop.mp4) && !reducedMotion() ? (
        <video ref={backdropRef} className="jh-backdrop" data-testid="jarvis-backdrop" data-state={orbState} autoPlay loop muted playsInline aria-hidden="true" poster={backdrop.poster ? "/api/assets/jarvis/backdrop.jpg" : undefined}>
          {backdrop.webm && <source src="/api/assets/jarvis/backdrop.webm" type="video/webm" />}
          {backdrop.mp4 && <source src="/api/assets/jarvis/backdrop.mp4" type="video/mp4" />}
        </video>
      ) : backdrop?.poster ? (
        <img className="jh-backdrop" data-testid="jarvis-backdrop" data-state={orbState} src="/api/assets/jarvis/backdrop.jpg" alt="" aria-hidden="true" />
      ) : null}
      {booting && (
        <div className={`jh-boot${bootFading ? " fading" : ""}`} data-testid="jarvis-boot" aria-hidden="true">
          <div className="jh-boot-inner">
            <div className="jh-boot-title">VOICE COMMANDS</div>
            <div className="jh-boot-sub">Just A Rather Very Intelligent System</div>
            <div className="jh-boot-ring">
              <div className="jh-boot-ring-spin" />
            </div>
            <div className="jh-boot-log">
              {bootLines.map((l, i) => (
                <div key={i} className={l.cls}>{l.text}</div>
              ))}
            </div>
          </div>
        </div>
      )}

      <header className="jh-topbar">
        <span className="jh-brand">VOICE COMMANDS</span>
        <span className="jh-clock">{clock}</span>
        <span className="jh-telemetry">
          <span className={`jh-tele${online ? "" : " bad"}`} data-testid="jarvis-tele-desktop" title="The desktop agent on your Windows laptop (launch and PowerShell intents)">
            DESKTOP: <b>{status ? (online ? "ONLINE" : "OFFLINE") : "..."}</b>
          </span>
          <span className="jh-tele" title={status?.source === "example" ? "The example command set (import yours in Settings > Voice commands)" : "Your actions.json"}>
            {status?.source === "example" ? "TEMPLATE COMMANDS" : "COMMANDS"}: <b>{status ? status.actions : "..."}</b>
          </span>
          <span className={`jh-tele${voiceIn ? "" : " bad"}`} title="Browser speech recognition">
            VOICE: <b>{voiceIn ? "READY" : "TEXT ONLY"}</b>
          </span>
          {status?.assist && (
            <span
              className={`jh-tele${status.assist.state === "on" ? "" : " bad"}`}
              data-testid="jarvis-tele-ai"
              data-state={status.assist.state}
              title={
                status.assist.state === "on"
                  ? `When no command matches your words, they and your command names go to your model (${status.assist.model}) to pick one. It can only choose from your list; links, desktop commands and plans wait for your confirm.`
                  : `Phrase matching only: ${status.assist.detail}`
              }
            >
              AI: <b>{status.assist.state === "on" ? "ON" : status.assist.state === "off" ? "OFF" : "NO MODEL"}</b>
            </span>
          )}
          <span className={`jh-tele${linkUp === false ? " bad" : ""}`} title="The Vault Studio API">
            LINK: <b>{linkUp === null ? "..." : linkUp ? "ONLINE" : "OFFLINE"}</b>
          </span>
          {overlay && (
            <button type="button" className="jh-close" data-testid="jarvis-close" aria-label="Close Voice commands" onClick={onClose}>
              CLOSE
            </button>
          )}
        </span>
      </header>

      {status && (
        <div className="jh-agent" data-testid="jarvis-agent-chip" data-state={status.desktopAgent} role="status">
          {online ? DESKTOP_ONLINE_TEXT : DESKTOP_OFFLINE_TEXT}
        </div>
      )}
      {status?.problem && <div className="jh-agent" role="alert">{status.problem}</div>}

      <div className="jh-main">
        <div className="jh-center">
          <section className="jh-stage">
            <canvas ref={canvasRef} className="jh-orb" width={640} height={640} aria-label="Voice command core" role="img" />
            <div className={`jh-status-line${orbState !== "idle" ? " active" : ""}`} data-testid="jarvis-status-line">{STATUS_TEXT[orbState]}</div>
          </section>
          <section className="jh-feed" ref={feedRef} aria-live="polite" data-testid="jarvis-feed">
            {msgs.map((m) => (
              <Fragment key={m.id}>
                {m.understood && (
                  <div className="jh-read" data-testid="jarvis-understood" title="No command matched your exact words, so your model picked the closest one from your list.">
                    AI READ THAT AS <b>{m.understood}</b>
                  </div>
                )}
                <div className={`msg ${m.cls}`} data-testid={m.cls.startsWith("you") ? "jarvis-msg-you" : "jarvis-msg"} data-ai={m.ai ? "true" : undefined}>
                  {m.text}
                  {m.link && (
                    <>
                      {"\n"}
                      <a href={m.link} target="_blank" rel="noopener noreferrer">{m.link}</a>
                    </>
                  )}
                </div>
                {m.steps && (
                  <ol className="jh-steps" data-testid="jarvis-steps">
                    {m.steps.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ol>
                )}
                {(m.confirm || m.suggestions) && (
                  <div className="jh-chips" data-testid="jarvis-chips">
                    {m.confirm && (
                      <>
                        <button type="button" className="jh-chip go" data-testid="jarvis-confirm" onClick={() => void sendRef.current("confirm")}>
                          Confirm
                        </button>
                        <button type="button" className="jh-chip" data-testid="jarvis-cancel" onClick={() => void sendRef.current("cancel")}>
                          Cancel
                        </button>
                      </>
                    )}
                    {m.suggestions?.map((s) => (
                      <button
                        key={s}
                        type="button"
                        className="jh-chip"
                        data-testid="jarvis-suggestion"
                        title={needsDetail(s) ? "Puts this in the command box so you can finish it" : "Run this command"}
                        onClick={() => {
                          if (!needsDetail(s)) return void sendRef.current(s);
                          const el = inputRef.current;
                          if (el) {
                            el.value = s.slice(0, -3);
                            el.focus();
                          }
                        }}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                )}
              </Fragment>
            ))}
          </section>
        </div>

        <aside className="jh-side" aria-label="Voice commands and recent log">
          <h3>COMMANDS</h3>
          <ul data-testid="jarvis-intents">
            {intents.map((i) => (
              <li key={i.name}>
                <button
                  type="button"
                  className="jh-intent"
                  title={i.phrases.join(" · ")}
                  onClick={() => {
                    const el = inputRef.current;
                    if (el) {
                      el.value = i.phrases[0] ?? "";
                      el.focus();
                    }
                  }}
                >
                  {i.phrases[0]}
                  {desktopOnlyIntent(i) && <small>WINDOWS</small>}
                </button>
              </li>
            ))}
          </ul>
          <h3>RECENT</h3>
          <ul data-testid="jarvis-log" className="jh-recent">
            {log.length === 0 && <li className="jh-note">Nothing yet.</li>}
            {log.slice(0, 12).map((e, i) => (
              <li key={`${e.at}-${i}`} className={e.ok ? "" : "bad"} title={e.message}>
                {new Date(e.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} {e.text}
                {e.signed ? ` (${e.signed})` : ""}
              </li>
            ))}
          </ul>
          <p className="jh-note">
            Launch and PowerShell commands (marked WINDOWS) run only on your Windows laptop, through the desktop agent. Voice uses this browser's speech service.
          </p>
        </aside>
      </div>

      <footer className="jh-bar" ref={barRef}>
        <button
          type="button"
          className={`jh-mic${listening ? " listening" : ""}`}
          data-testid="jarvis-mic"
          disabled={!voiceIn}
          title={voiceIn ? "Push to talk" : (voiceNote ?? "Voice unavailable")}
          aria-label="Push to talk"
          aria-pressed={listening}
          onClick={toggleMic}
        >
          &#9679;
        </button>
        <input
          ref={inputRef}
          className="jh-cmd"
          data-testid="jarvis-input"
          type="text"
          autoComplete="off"
          spellCheck={false}
          aria-label="Voice command"
          placeholder="Type a command — try 'help' or 'what time is it'"
          onKeyDown={onKey}
        />
        <label className="jh-toggle" title="Speak replies">
          <input type="checkbox" data-testid="jarvis-voice-out" checked={voiceOut && prefs.voice} disabled={!prefs.voice || !hasSynthesis()} onChange={(e) => setVoiceOut(e.target.checked)} /> voice
        </label>
        <label className="jh-toggle" title="Always listening — say 'studio' then a command">
          <input type="checkbox" data-testid="jarvis-wake" checked={wake} disabled={!voiceIn} onChange={(e) => setWake(e.target.checked)} /> wake
        </label>
        {voiceNote && (
          <div className="jh-voice-note" data-testid="jarvis-voice-note">{voiceNote}</div>
        )}
      </footer>
    </div>
  );
}

/** The `jarvis` view: the section intro, then the HUD filling the page. */
export function JarvisPage() {
  return (
    <section aria-label="Voice commands" data-testid="jarvis-view" className="vs-page" style={{ display: "flex", flexDirection: "column", gap: 12, minHeight: 0 }}>
      <SectionIntro view="jarvis" />
      <div style={{ flex: 1, minHeight: 420, display: "flex", flexDirection: "column", borderRadius: 12, overflow: "hidden" }}>
        <JarvisHud />
      </div>
    </section>
  );
}
