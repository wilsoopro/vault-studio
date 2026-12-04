/** Types for scripts/doctor.mjs (imported by server/doctor.test.ts). */
export type DoctorLevel = "PASS" | "WARN" | "FAIL";
export interface DoctorResult {
  level: DoctorLevel;
  label: string;
  detail: string;
}
export const MIN_NODE_MAJOR: number;
export const SQLITE_NODE: [number, number];
export function formatLine(r: DoctorResult): string;
export function summarize(results: DoctorResult[]): { line: string; exitCode: 0 | 1 };
export function checkNode(versions?: { node?: string }): DoctorResult;
export function maskToken(token: string): string;
export function loginUrl(host: string, port: number, token: string): string;
export function scrub(text: string): string;
export function which(name: string, env?: NodeJS.ProcessEnv): string | null;
export function checkBudget(budget: { mode: string; monthlyUsd?: number; warnAtPct?: number; allowUnpriced?: boolean } | undefined): DoctorResult;
export function checkSetup(home: string, host: string, port: number): DoctorResult;
export function checkSlacker(slacker: { enabled?: boolean; command?: string; home?: string; model?: string } | undefined, env?: NodeJS.ProcessEnv, userHome?: string): DoctorResult;
export function runDoctor(env?: NodeJS.ProcessEnv): Promise<DoctorResult[]>;
