/**
 * server/tools/builtins/index.ts — assemble a ToolRegistry with every built-in
 * tool registered. The registry is stateless; per-request state flows through
 * ToolContext at run() time.
 */
import { ToolRegistry, type Tool } from "../registry.js";
import {
  readFileTool,
  writeFileTool,
  editFileTool,
  listDirTool,
  globTool,
  grepTool,
} from "./fs-tools.js";
import { shellTool } from "./shell.js";
import { webFetchTool } from "./web.js";
import { todoTool, memoryTool, spawnSubagentTool } from "./misc.js";

/** All built-in tools in a stable order. */
export const builtinTools: Tool[] = [
  readFileTool,
  writeFileTool,
  editFileTool,
  listDirTool,
  globTool,
  grepTool,
  shellTool,
  webFetchTool,
  todoTool,
  memoryTool,
  spawnSubagentTool,
];

export function createDefaultRegistry(): ToolRegistry {
  const reg = new ToolRegistry();
  for (const t of builtinTools) reg.register(t);
  return reg;
}
