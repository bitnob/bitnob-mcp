import { randomUUID } from "node:crypto";

// An error whose payload is returned to the AI as the tool result.
export class ToolError extends Error {
  constructor(public payload: Record<string, unknown>) {
    super("tool error");
  }
}

export const OUTCOME_UNKNOWN =
  "unknown: the request may have been applied. Check whether it went through, or retry with the same reference_used or idempotency_key_used. Never retry with a new one.";

export function errorPayload(error: unknown): Record<string, unknown> {
  return error instanceof ToolError ? error.payload : { error: String((error as Error)?.message ?? error) };
}

// Why a request got no response, in a few words.
export function failureReason(error: unknown): string {
  const e = error as Error & { cause?: { code?: string } };
  if (e?.name === "TimeoutError") return "timed out";
  if (e?.name === "AbortError") return "cancelled by the client";
  return `${e?.message ?? e}${e?.cause?.code ? ` (${e.cause.code})` : ""}`;
}

// Runs fn and adds ctx to any error it throws. ctx is read when the error
// happens, so fields set along the way (a reference, a customer id) are
// included once they're known.
export async function withContext<T>(ctx: Record<string, unknown>, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw new ToolError({ ...errorPayload(error), ...ctx });
  }
}

// The caller's value when there is one, otherwise a new one. Used for every
// reference and idempotency key, so an empty string is replaced too.
export function orNew(value: unknown, prefix?: string): string {
  if (typeof value === "string" && value !== "") return value;
  return prefix ? `${prefix}-${randomUUID()}` : randomUUID();
}
