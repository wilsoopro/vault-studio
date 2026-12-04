#!/usr/bin/env node
/**
 * scripts/make-intro-video.mjs — renders the bundled "vault opening" intro.
 *
 * Draws every frame in plain JavaScript (no dependencies) and pipes raw RGB
 * frames into ffmpeg, which encodes:
 *   assets/intro/vault-open.webm   (VP9, played first by the browser)
 *   assets/intro/vault-open.mp4    (H.264, fallback)
 *   assets/intro/vault-open-poster.jpg
 *
 * Needs ffmpeg on PATH. Run: node scripts/make-intro-video.mjs
 * The output is committed, so end users never need ffmpeg.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "assets", "intro");
fs.mkdirSync(outDir, { recursive: true });

const W = 1280, H = 720, FPS = 30, SECONDS = 4.6;
const FRAMES = Math.round(FPS * SECONDS);
const cx = W / 2, cy = H / 2, R = 230;
const BG = [13, 17, 23];        // matches the app's dark background
const ACCENT = [88, 166, 255];  // app blue
const GLOW = [255, 214, 140];   // warm light behind the door

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };

/** Colour of the closed door at door-local point (dx, dy) from its centre, wheel turned by `ang`. */
function doorColor(dx, dy, ang) {
  const r = Math.hypot(dx, dy);
  const nx = dx / R, ny = dy / R;
  // brushed-steel base with a top-left light
  const light = 0.55 + 0.35 * clamp(-(nx * 0.6 + ny * 0.8) * 0.5 + 0.5);
  let c = [70 * light + 20, 78 * light + 20, 92 * light + 24];
  // outer rim
  if (r > R * 0.9) {
    const rim = 1 - Math.abs((r - R * 0.95) / (R * 0.05));
    c = mix(c, [150, 160, 178], clamp(rim) * 0.9);
  } else if (r > R * 0.86) {
    c = mix(c, [25, 30, 38], 0.8); // groove
  }
  // bolts
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const bx = Math.cos(a) * R * 0.78, by = Math.sin(a) * R * 0.78;
    const d = Math.hypot(dx - bx, dy - by);
    if (d < R * 0.045) c = mix([120, 130, 146], [200, 208, 220], clamp(1 - d / (R * 0.045)));
  }
  // wheel: ring + 3 spokes + hub, rotated by ang
  const ca = Math.cos(-ang), sa = Math.sin(-ang);
  const wx = dx * ca - dy * sa, wy = dx * sa + dy * ca;
  const wr = Math.hypot(wx, wy);
  let wheel = 0;
  if (wr > R * 0.46 && wr < R * 0.53) wheel = 1;
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2;
    const ux = Math.cos(a), uy = Math.sin(a);
    const along = wx * ux + wy * uy, across = Math.abs(-wx * uy + wy * ux);
    if (along > 0 && along < R * 0.62 && across < R * 0.035) wheel = 1;
    // spoke knobs beyond the ring
    if (Math.hypot(wx - ux * R * 0.62, wy - uy * R * 0.62) < R * 0.06) wheel = 1;
  }
  if (wr < R * 0.12) wheel = 1;
  if (wheel) c = mix([170, 180, 196], ACCENT, 0.25 + 0.2 * clamp(-ny));
  return c;
}

function renderFrame(f, buf) {
  const t = f / FPS;
  // 0-1.7s wheel turns, 1.7-3.3s door swings open, 3.0-4.6s light fills then settles
  const spin = ease(clamp(t / 1.7)) * Math.PI * 1.25;
  const open = ease(clamp((t - 1.7) / 1.6));           // 0 closed → 1 open
  const flood = smooth(2.9, 3.9, t);                    // light fills screen
  const settle = smooth(3.7, 4.6, t);                   // fade light to app background
  const s = Math.max(0.02, Math.cos(open * Math.PI * 0.48)); // perspective squash
  const hinge = cx + R;
  let i = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = x - cx, dy = y - cy;
      const rr = Math.hypot(dx, dy);
      // background: dark vignette
      const vig = 1 - 0.35 * clamp(rr / 900);
      let c = [BG[0] * vig, BG[1] * vig, BG[2] * vig];
      // doorway (the hole) — shows warm light as the door opens
      if (rr < R) {
        const g = open * (1 - 0.5 * rr / R);
        c = mix([6, 8, 12], GLOW, clamp(g));
      }
      // soft halo spilling out of the doorway
      if (open > 0 && rr >= R) c = mix(c, GLOW, clamp(open * 0.35 * Math.exp(-(rr - R) / 90)));
      // the door, squashed toward its right-hand hinge
      const lx = (x - hinge) / s + hinge - cx;
      if (Math.hypot(lx, dy) < R) {
        const dc = doorColor(lx, dy, spin);
        const shade = 0.55 + 0.45 * s; // darker as it turns away
        c = [dc[0] * shade, dc[1] * shade, dc[2] * shade];
      }
      // flood of light, then settle into the app background
      c = mix(c, GLOW, flood * 0.85);
      c = mix(c, BG, settle);
      buf[i++] = c[0]; buf[i++] = c[1]; buf[i++] = c[2];
    }
  }
}

function fontFile() {
  const candidates = ["C:/Windows/Fonts/segoeuib.ttf", "C:/Windows/Fonts/arialbd.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/System/Library/Fonts/Helvetica.ttc"];
  return candidates.find((p) => fs.existsSync(p));
}

const font = fontFile();
const esc = (p) => p.replace(/\\/g, "/").replace(/:/g, "\\:");
const title = font
  ? `,drawtext=fontfile='${esc(font)}':text='Vault Studio':fontcolor=0xE6EDF3:fontsize=64:x=(w-text_w)/2:y=(h-text_h)/2-14:alpha='clip((t-3.7)/0.6,0,1)'` +
    `,drawtext=fontfile='${esc(font)}':text='Your notes, your agents, your machine':fontcolor=0x8B949E:fontsize=24:x=(w-text_w)/2:y=(h/2)+44:alpha='clip((t-4.0)/0.5,0,1)'`
  : "";

const raw = path.join(outDir, "frames.rgb");
const fd = fs.openSync(raw, "w");
const buf = new Uint8ClampedArray(W * H * 3);
for (let f = 0; f < FRAMES; f++) {
  renderFrame(f, buf);
  fs.writeSync(fd, buf);
  if (f % 30 === 0) process.stdout.write(`frame ${f}/${FRAMES}\n`);
}
fs.closeSync(fd);

const input = ["-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${W}x${H}`, "-r", String(FPS), "-i", raw];
const vf = ["-vf", `format=yuv420p${title}`];
function run(args, label) {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", ...args], { stdio: "inherit" });
  if (r.status !== 0) { console.error(`ffmpeg failed: ${label}`); process.exit(1); }
  console.log(`wrote ${label}`);
}
run([...input, ...vf, "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "34", "-row-mt", "1", "-an", path.join(outDir, "vault-open.webm")], "vault-open.webm");
run([...input, ...vf, "-c:v", "libx264", "-preset", "slow", "-crf", "24", "-movflags", "+faststart", "-an", path.join(outDir, "vault-open.mp4")], "vault-open.mp4");
run(["-y", "-i", path.join(outDir, "vault-open.mp4"), "-frames:v", "1", "-q:v", "4", path.join(outDir, "vault-open-poster.jpg")], "vault-open-poster.jpg");
fs.rmSync(raw);
void spawn;
