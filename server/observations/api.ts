/**
 * server/observations/api.ts — wire the observation store into the Express app.
 *
 * createObservations() builds the durable store and exposes registerApiRoutes(api),
 * which mounts the read + clear routes on the token-gated /api router (same auth
 * as the rest of the API — no separate credential, like lessons). The CAPTURE
 * side (writing observations) is NOT a route: it happens inside the agent loop
 * via consumeChatRun's `observe` hook (see server/chat-run.ts and server/index.ts),
 * so there is no network listener that writes observations.
 *
 * The store redacts args/result on write; the login token is passed in as an
 * extra literal secret so it is scrubbed if it ever appears in a captured arg.
 */
import { type Router } from "express";
import { ObservationStore } from "./store.js";

export interface CreateObservationsDeps {
  observationsFile: string;
  /** Extra literal secrets (e.g. the login token) to scrub from args/result. */
  secrets?: string[];
  log?: (msg: string) => void;
}

export interface Observations {
  store: ObservationStore;
  registerApiRoutes: (api: Router) => void;
}

/** Hard ceiling on how many rows a single list request can ask for. */
const MAX_LIMIT = 1000;

export function createObservations(deps: CreateObservationsDeps): Observations {
  const store = new ObservationStore(deps.observationsFile, {
    ...(deps.secrets ? { secrets: deps.secrets } : {}),
    ...(deps.log ? { log: deps.log } : {}),
  });

  function registerApiRoutes(api: Router): void {
    // Recent observations, newest first; `?limit=` is clamped to [1, MAX_LIMIT].
    api.get("/observations", (req, res) => {
      const raw = Number(req.query["limit"]);
      const limit = Number.isFinite(raw) && raw > 0 ? Math.min(Math.floor(raw), MAX_LIMIT) : undefined;
      res.json({ observations: limit !== undefined ? store.list(limit) : store.list() });
    });

    // Clear the captured observations (both generations).
    api.delete("/observations", (_req, res) => res.json({ ok: store.clear() }));
  }

  return { store, registerApiRoutes };
}
