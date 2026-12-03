// The API as the tools see it: one call() that turns failures into tool
// errors, the sandbox check, and the gate every write goes through.

import { describeError, request, type Api, type ApiResponse } from "./client.js";
import type { Config } from "./config.js";
import { failureReason, OUTCOME_UNKNOWN, ToolError } from "./errors.js";
import type { WhoAmI } from "./responses.js";

export interface CallOptions {
  query?: Record<string, unknown>;
  body?: unknown;
  idempotencyKey?: string;
  // Whether the call can change something, when the method doesn't say
  // (rules.ts treats some POSTs as reads and a GET as a write). Decides
  // whether a failure is "outcome unknown".
  write?: boolean;
  // Which step of a multi-step tool this is, for the log.
  step?: string;
}

export interface BitnobApi {
  call(api: Api, method: string, path: string, options?: CallOptions): Promise<ApiResponse>;
  businessEnvironment(): Promise<string>;
  assertWritesAllowed(api: Api): Promise<void>;
  assertSensitiveReadAllowed(name: string, api: Api): Promise<void>;
}

export function createApi(config: Config): BitnobApi {
  // Whether the Business credentials are sandbox credentials, from
  // /api/whoami. Only an answer is cached. A failed check (a blip, a 429, a
  // 5xx) is reported and tried again on the next call, rather than blocking
  // every write until a restart.
  let environment: Promise<string> | undefined;
  async function businessEnvironment(): Promise<string> {
    environment ??= (async () => {
      const r = await request({ api: "business", method: "GET", path: "/api/whoami", business: config.business, step: "sandbox_check" });
      const env = r.status === 200 ? (r.body as { data?: WhoAmI } | undefined)?.data?.environment : undefined;
      if (typeof env !== "string") throw new Error(`/api/whoami returned ${r.status}${r.status === 200 ? " without data.environment" : ""}`);
      return env;
    })();
    try {
      return await environment;
    } catch (error) {
      environment = undefined;
      throw new ToolError({ error: `Couldn't check whether these are sandbox credentials: ${failureReason(error)}. Nothing was sent. Try again shortly.` });
    }
  }

  async function assertWritesAllowed(api: Api) {
    if (config.production) return;
    if (api === "enterprise") {
      throw new ToolError({ error: "The Enterprise API has no sandbox, so this server makes no Enterprise changes unless the user started it with --production. Don't suggest that flag unless the user has said they want to work with real funds." });
    }
    const env = await businessEnvironment();
    if (env !== "sandbox") {
      throw new ToolError({
        error: `These are ${env} credentials, and this server only makes changes with sandbox credentials. Nothing was sent. Use sandbox credentials. Don't suggest --production unless the user has said they want to move real money.`,
      });
    }
  }

  // Account data on live credentials needs --production, so a server started
  // for sandbox work can't be used to read a real account.
  async function assertSensitiveReadAllowed(name: string, api: Api) {
    if (config.production) return;
    if (api === "enterprise") {
      throw new ToolError({
        error: `${name} returns your organization's real data: the Enterprise API has no sandbox. Enterprise reads need the --production flag, apart from the API key's details and reference lists. Nothing was sent.`,
        next_step: "Tell the user. Only they can allow it, by restarting the server with --production.",
      });
    }
    const env = await businessEnvironment();
    if (env !== "sandbox") {
      throw new ToolError({
        error: `${name} returns account data, and these are ${env} credentials. On live credentials, reads of account data need the --production flag. Nothing was sent.`,
        next_step: "Tell the user. Only they can allow it, by restarting the server with --production.",
      });
    }
  }

  async function call(api: Api, method: string, path: string, { query, body, idempotencyKey, step, write = method !== "GET" }: CallOptions = {}) {
    let res: ApiResponse;
    try {
      res = await request({
        api, method, path, query, body, idempotencyKey, step,
        business: config.business,
        enterpriseApiKey: config.enterpriseApiKey,
      });
    } catch (error) {
      // No response: a timeout, a cancellation or a network failure. A write
      // may still have been applied.
      throw new ToolError({ request: `${method} ${path}`, error: `No response: ${failureReason(error)}`, ...(write ? { outcome: OUTCOME_UNKNOWN } : {}) });
    }
    if (res.status >= 400) {
      throw new ToolError({ request: `${method} ${path}`, ...describeError(res), ...(write && res.status >= 500 ? { outcome: OUTCOME_UNKNOWN } : {}) });
    }
    return res;
  }

  return { call, businessEnvironment, assertWritesAllowed, assertSensitiveReadAllowed };
}
