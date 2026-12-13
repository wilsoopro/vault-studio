import { defineConfig, type Plugin } from "vite";
import { writeBuildStamp } from "./scripts/build-stamp.mjs";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * After a successful build, record the version and commit it was made from in
 * dist. scripts/start.mjs reads it to decide whether an update needs a rebuild.
 * writeBundle runs only once every file is written, so a failed build leaves no stamp.
 */
function buildStampPlugin(): Plugin {
  return {
    name: "vault-studio-build-stamp",
    apply: "build",
    writeBundle() {
      writeBuildStamp(here);
    },
  };
}

/**
 * S6: the API port the dev proxy targets — VAULT_STUDIO_PORT, the same
 * variable the server listens on (default 5480), so `VAULT_STUDIO_PORT=5490
 * npm run dev` moves both. An invalid value stops Vite, as it stops the server.
 */
function apiPort(): number {
  const raw = process.env.VAULT_STUDIO_PORT?.trim();
  if (!raw) return 5480;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n < 1 || n > 65535) throw new Error(`VAULT_STUDIO_PORT: "${raw}" is not a port (1-65535)`);
  return n;
}
const api = `http://127.0.0.1:${apiPort()}`;

/**
 * The SPA source lives in web/; the production bundle is emitted to dist/ at the
 * repo root, which the Express server serves statically (see server/index.ts
 * `webDistDir`). In dev, Vite proxies /api, /login and /logout to the API
 * server. The proxy keeps the browser's Origin (http://localhost:5173), so the
 * API must be started with `--dev-origins` (or VAULT_STUDIO_DEV_ORIGINS=1) to
 * accept it: `npm run dev` does that. See docs/CONFIG.md, "Developing".
 */
export default defineConfig({
  root: path.resolve(here, "web"),
  plugins: [react(), tailwindcss(), buildStampPlugin()],
  resolve: {
    alias: {
      // Share the one source-of-truth types module with the server.
      "@shared": path.resolve(here, "shared"),
    },
  },
  build: {
    outDir: path.resolve(here, "dist"),
    emptyOutDir: true,
    sourcemap: true,
  },
  server: {
    port: 5173,
    proxy: {
      "/api": { target: api, changeOrigin: false },
      "/login": { target: api, changeOrigin: false },
      // qr-pair: the phone's one-time pairing link.
      "/pair": { target: api, changeOrigin: false },
      "/logout": { target: api, changeOrigin: false },
    },
  },
});
