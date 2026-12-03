// One JSON line on stderr per API call, so there's a local record of what the
// AI did, separate from the client's transcript. stdout is the MCP protocol,
// so nothing goes there.
//
// Logged: the tool, the step, method, path, status, duration, the API's
// request and correlation ids, the error code, and the reference and
// idempotency key sent. Never request or response bodies, query strings
// (they can hold emails and names), or headers (they hold credentials).
// Set BITNOB_MCP_LOG=off to turn it off.

import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The bundle has the version built in (scripts/bundle.mjs). The unbundled
// build reads it from package.json.
declare const __BITNOB_MCP_VERSION__: string | undefined;
export const VERSION: string = typeof __BITNOB_MCP_VERSION__ === "undefined"
  ? JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8")).version
  : __BITNOB_MCP_VERSION__;

export const USER_AGENT = `bitnob-mcp/${VERSION}`;

// The tool being run and the client's cancel signal for it, set by the
// CallTool handler for everything it awaits.
export const toolContext = new AsyncLocalStorage<{ tool: string; signal?: AbortSignal }>();

export interface CallLog {
  step?: string;
  method: string;
  path: string;
  status?: number;
  duration_ms: number;
  request_id?: string;
  correlation_id?: string;
  code?: string;
  reference?: string;
  idempotency_key?: string;
  error?: string;
}

export function logCall(entry: CallLog) {
  if (process.env.BITNOB_MCP_LOG === "off") return;
  const line = { ts: new Date().toISOString(), event: "api_call", tool: toolContext.getStore()?.tool, ...entry };
  process.stderr.write(`${JSON.stringify(line)}\n`);
}
