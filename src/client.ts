import { logCall, toolContext, USER_AGENT, type CallLog } from "./log.js";
import { businessHeaders, type BusinessCredentials } from "./auth.js";

export const BASE_URLS = {
  business: "https://api.bitnob.com",
  enterprise: "https://api.platform.bitnob.com",
} as const;

export type Api = keyof typeof BASE_URLS;

export const REQUEST_TIMEOUT_MS = 20_000;

export interface ApiResponse {
  status: number;
  body: unknown;
  retryAfter?: string;
}

export interface RequestOptions {
  api: Api;
  method: string;
  path: string;
  query?: Record<string, unknown>;
  body?: unknown;
  business?: BusinessCredentials;
  enterpriseApiKey?: string;
  idempotencyKey?: string;
  // Which step of a multi-step tool this is, for the log.
  step?: string;
}

// Sends one request. Business requests are HMAC-signed locally; Enterprise
// requests carry the API key. Credentials never leave this process except as
// those headers, and are never returned to the caller.
export async function request(opts: RequestOptions): Promise<ApiResponse> {
  const url = new URL(opts.path, BASE_URLS[opts.api]);
  for (const [key, value] of Object.entries(opts.query ?? {})) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  }
  const body = opts.body === undefined ? "" : JSON.stringify(opts.body);
  let headers: Record<string, string>;
  if (opts.api === "business") {
    if (!opts.business) throw new Error("Business API credentials aren't set (BITNOB_CLIENT_ID, BITNOB_CLIENT_SECRET).");
    headers = businessHeaders(opts.business, body);
  } else {
    if (!opts.enterpriseApiKey) throw new Error("BITNOB_ENTERPRISE_API_KEY isn't set.");
    headers = { "X-API-Key": opts.enterpriseApiKey, "Content-Type": "application/json" };
    // server.ts generates the key and returns it to the caller, so a retry
    // can send the same one.
    if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
  }
  headers["User-Agent"] = USER_AGENT;
  const sent = (opts.body ?? {}) as Record<string, unknown>;
  const entry: CallLog = {
    step: opts.step,
    method: opts.method,
    path: url.pathname,
    duration_ms: 0,
    reference: typeof sent.reference === "string" ? sent.reference : undefined,
    idempotency_key: headers["Idempotency-Key"] ?? (typeof sent.idempotency_key === "string" ? sent.idempotency_key : undefined),
  };
  const started = performance.now();
  try {
    // Give up well before an MCP client's usual 60s request timeout, so the
    // error (with the reference to retry with) reaches the caller. Stop at
    // once if the client cancels the tool call.
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const cancel = toolContext.getStore()?.signal;
    // AbortSignal.any arrived in Node 20.3; older Node 20 keeps only the timeout.
    const signal = cancel && typeof AbortSignal.any === "function" ? AbortSignal.any([cancel, timeout]) : timeout;
    const res = await fetch(url, { method: opts.method, headers, body: body || undefined, signal });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {}
    const b = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, any>;
    Object.assign(entry, { status: res.status, request_id: b.request_id, correlation_id: b.correlation_id, code: b.code ?? b.error?.code });
    return { status: res.status, body: parsed, retryAfter: res.headers.get("retry-after") ?? undefined };
  } catch (error) {
    const e = error as Error & { cause?: { code?: string } };
    entry.error = e?.name === "TimeoutError" ? "timeout" : e?.name === "AbortError" ? "cancelled" : (e?.cause?.code ?? e?.name ?? "error");
    throw error;
  } finally {
    entry.duration_ms = Math.round(performance.now() - started);
    logCall(entry);
  }
}

// Each company gets either the current or the new error codes until its
// cutoff date. normalizedCode is the new code for both.
const NEW_CODES: Record<string, string> = {
  PROVIDER_ERROR: "PROCESSING_ERROR",
  BVN_PROVIDER_UNAVAILABLE: "BVN_VERIFICATION_UNAVAILABLE",
};

export function describeError(res: ApiResponse) {
  const b = (res.body ?? {}) as Record<string, any>;
  const code: string | undefined = b.code ?? b.error?.code;
  return {
    status: res.status,
    code,
    normalized_code: code ? (NEW_CODES[code] ?? code) : undefined,
    detail: b.detail ?? b.message ?? b.error?.message,
    // Field-level messages on a validation error, such as
    // {"country": "Country is required"}.
    details: b.error?.details ?? b.details,
    extensions: b.extensions,
    request_id: b.request_id,
    correlation_id: b.correlation_id,
    retry_after_seconds: res.retryAfter,
    // A gateway error page or other non-JSON body.
    body_text: typeof res.body === "string" && res.body ? res.body.slice(0, 500) : undefined,
  };
}
