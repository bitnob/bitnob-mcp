import type { BitnobApi } from "../api.js";
import type { Api } from "../client.js";
import type { Config } from "../config.js";

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, unknown>;
  // Writes load only with --allow-writes and pass the sandbox gate first.
  write: boolean;
  api: Api;
  // Arguments come from the AI and aren't checked against inputSchema, so
  // each tool checks what it relies on.
  run: (args: Record<string, any>) => Promise<unknown>;
  // Extra facts for the confirmation prompt when the arguments alone don't
  // say what will happen, such as the amount behind a quote id. Throws if it
  // can't get them.
  confirmDetails?: (args: Record<string, any>) => Promise<Record<string, unknown>>;
}

export interface ToolContext {
  config: Config;
  api: BitnobApi;
}
