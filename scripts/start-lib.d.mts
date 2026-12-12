/** Types for scripts/start-lib.mjs (imported by server/start-script.test.ts). */
export const MIN_NODE_MAJOR: number;
export function nodeTooOld(version: string): boolean;
export function nodeTooOldMessage(version: string): string;
export function needsInstall(state: { hasDependencies: boolean; lockMtimeMs?: number | undefined; installedLockMtimeMs?: number | undefined }): boolean;
export function needsBuild(state: { distMtimeMs?: number | undefined; sourceCommitMs?: number | undefined }): boolean;
export function parseStartArgs(argv: readonly string[]): { mode: "app" | "preview" | "full" | "help"; pass: string[]; bad: string[] };
export const START_HELP: string;
