/**
 * web/src/components/MatrixRain.tsx — the Matrix theme's digital rain (wave
 * 7, #30), drawn on ONE canvas fixed behind the whole app.
 *
 * Readability rules (see lib/matrix.ts): the canvas sits at z-index -1 under
 * every panel (panels stay opaque near-black), it is never more opaque than
 * RAIN_MAX_ALPHA, it is aria-hidden and takes no pointer events, and it is
 * only mounted while the Matrix theme is active.
 *
 * Motion: with prefers-reduced-motion (read live, so a change applies at
 * once) or while the tab is hidden it draws ONE still frame and stops; the
 * `data-animated` attribute says which (the e2e test reads it). The frame
 * rate is capped (RAIN_FPS) and the device pixel ratio is capped at 1, so the
 * ambience costs little.
 */
import { useEffect, useRef, useState } from "react";
import { RAIN_CHARS, RAIN_FONT_PX, RAIN_FPS, RAIN_GLYPH, RAIN_HEAD, RAIN_MAX_ALPHA, rainColumnCount, rainShouldAnimate } from "../lib/matrix";

const REDUCED_MQ = "(prefers-reduced-motion: reduce)";

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(REDUCED_MQ).matches;
}

export function MatrixRain() {
  const ref = useRef<HTMLCanvasElement>(null);
  const [animated, setAnimated] = useState(false);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    let drops: number[] = [];
    let raf = 0;
    let last = 0;
    const glyph = (): string => RAIN_CHARS[Math.floor(Math.random() * RAIN_CHARS.length)]!;

    const resize = (): void => {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
      const cols = rainColumnCount(canvas.width, RAIN_FONT_PX);
      const rows = Math.ceil(canvas.height / RAIN_FONT_PX);
      // Each column starts at a random height so the first frame is already "rain".
      drops = Array.from({ length: cols }, (_, i) => drops[i] ?? Math.floor(Math.random() * rows));
      ctx.font = `${RAIN_FONT_PX}px ui-monospace, monospace`;
    };

    /** One step: fade what is there, then draw each column's head and the glyph above it. */
    const step = (): void => {
      ctx.fillStyle = "rgba(0, 0, 0, 0.12)";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const rows = Math.ceil(canvas.height / RAIN_FONT_PX);
      for (let i = 0; i < drops.length; i++) {
        const y = drops[i]! * RAIN_FONT_PX;
        ctx.fillStyle = RAIN_GLYPH;
        ctx.fillText(glyph(), i * RAIN_FONT_PX, y - RAIN_FONT_PX);
        ctx.fillStyle = RAIN_HEAD;
        ctx.fillText(glyph(), i * RAIN_FONT_PX, y);
        drops[i] = drops[i]! > rows && Math.random() > 0.975 ? 0 : drops[i]! + 1;
      }
    };

    /** A still frame for reduced motion / a hidden tab: a few steps, then stop. */
    const still = (): void => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (let n = 0; n < 24; n++) step();
    };

    const loop = (t: number): void => {
      raf = window.requestAnimationFrame(loop);
      if (t - last < 1000 / RAIN_FPS) return;
      last = t;
      step();
    };

    const apply = (): void => {
      window.cancelAnimationFrame(raf);
      const animate = rainShouldAnimate({ reducedMotion: prefersReducedMotion(), hidden: document.hidden });
      setAnimated(animate);
      if (animate) raf = window.requestAnimationFrame(loop);
      else still();
    };

    resize();
    apply();
    const onResize = (): void => {
      resize();
      if (!rainShouldAnimate({ reducedMotion: prefersReducedMotion(), hidden: document.hidden })) still();
    };
    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", apply);
    const mq = typeof window.matchMedia === "function" ? window.matchMedia(REDUCED_MQ) : undefined;
    mq?.addEventListener("change", apply);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", apply);
      mq?.removeEventListener("change", apply);
    };
  }, []);

  return <canvas ref={ref} className="vs-matrix-rain" data-testid="matrix-rain" data-animated={animated} aria-hidden="true" style={{ opacity: RAIN_MAX_ALPHA }} />;
}
