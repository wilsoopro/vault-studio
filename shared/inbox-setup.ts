/**
 * shared/inbox-setup.ts — the Inbox's Set up tab: where each step stands and the one action each
 * step needs. Shared by server/inbox-setup.ts and web/src/components/InboxSetup.tsx.
 *
 * Every action is a person's click. Studio never signs in for you and never installs anything.
 */
import { z } from "zod";

export const SETUP_STEP_IDS = ["vault", "schedule"] as const;
export type SetupStepId = (typeof SETUP_STEP_IDS)[number];

/** done: nothing to do. todo: one click in Studio. blocked: needs something outside Studio (a folder, a provider). error: tried and failed. */
export type SetupStepState = "done" | "todo" | "blocked" | "error";

export const SETUP_ACTIONS = ["create-vault", "schedule"] as const;
export type SetupAction = (typeof SETUP_ACTIONS)[number];
export const SetupActionSchema = z.enum(SETUP_ACTIONS);

export interface SetupStep {
  id: SetupStepId;
  title: string;
  state: SetupStepState;
  /** One or two plain sentences: where the step stands, or what is wrong. */
  detail: string;
  /** Short facts shown under the detail ("Job: Daily brief"). */
  facts: string[];
  /** The button this step offers now, if any. */
  action?: { id: SetupAction; label: string };
}

export interface InboxSetupView {
  steps: SetupStep[];
  done: number;
  total: number;
  /** False on a request from another device: it can read this list but start nothing. */
  fromThisComputer: boolean;
  schedule: {
    /** "HH:MM" the brief runs at (the job's, else the suggested 06:00). */
    time: string;
    /** ISO weekdays, 1 = Monday … 7 = Sunday. */
    days: number[];
    enabled: boolean;
    /** The provider the brief runs on, and whether it is an API account (not a personal CLI sign-in). */
    provider?: string;
    providerIsApi: boolean;
    /** The kill switch pauses every scheduled run. */
    paused: boolean;
  };
  vault?: { root: string; dailyDir?: string };
}

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "a time as HH:MM (24-hour)");

/** Body of each action. Anything else in a body is refused. */
export const SetupActionBodies = {
  "create-vault": z.object({}).strict(),
  schedule: z.object({ time: clock, days: z.array(z.number().int().min(1).max(7)).min(1).max(7) }).strict(),
} satisfies Record<SetupAction, z.ZodTypeAny>;

export interface SetupActionResult {
  ok: boolean;
  /** What happened, in one sentence. */
  message: string;
  view: InboxSetupView;
}
