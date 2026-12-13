/** Types for scripts/start-lib.mjs (imported by server/start-script.test.ts). */
export const MIN_NODE_MAJOR: number;
export function nodeTooOld(version: string): boolean;
export function nodeTooOldMessage(version: string): string;
export function needsInstall(state: { hasDependencies: boolean; lockMtimeMs?: number | undefined; installedLockMtimeMs?: number | undefined }): boolean;
export interface BuildStamp { version: string; commit: string | null }
export const BUILD_STAMP_FILE: string;
export function buildStamp(source: { version?: unknown; commit?: unknown }): BuildStamp;
export function parseBuildStamp(text: unknown): BuildStamp | undefined;
export function needsBuild(state: { hasBuild: boolean; builtStamp?: BuildStamp | undefined; currentStamp: BuildStamp }): boolean;
export function npmCliCandidates(nodeDir: string, npmExecPath: string | undefined, join: (...parts: string[]) => string, sep: string): string[];
export function parseStartArgs(argv: readonly string[]): { mode: "app" | "preview" | "full" | "help"; pass: string[]; bad: string[] };
export const START_HELP: string;
