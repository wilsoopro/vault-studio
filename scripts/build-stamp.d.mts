/** Types for scripts/build-stamp.mjs (imported by vite.config.ts). */
import type { BuildStamp } from "./start-lib.mjs";
export function readCurrentStamp(root: string): BuildStamp;
export function readBuiltStamp(root: string): BuildStamp | undefined;
export function writeBuildStamp(root: string): void;
export function sameFolder(a: string, b: string, platform?: NodeJS.Platform): boolean;
