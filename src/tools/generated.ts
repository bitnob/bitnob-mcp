// One tool per operation in the OpenAPI specs, from src/generated/tools.json
// (npm run generate).

import type { Api } from "../client.js";
import toolsJson from "../generated/tools.json" with { type: "json" };
import { orNew, ToolError, withContext } from "../errors.js";
import { CARD_SECRET_PATHS, DESTRUCTIVE_TOOLS, isSensitiveRead, READ_ONLY_POSTS, REPLACED_TOOLS, segment, WRITING_GETS } from "../rules.js";
import { payoutQuoteDetails } from "./payout.js";
import type { ToolContext, ToolDef } from "./types.js";

export interface GeneratedTool {
  name: string;
  api: Api;
  method: string;
  path: string;
  toolset: string;
  description: string;
  pathParams: string[];
  queryParams: string[];
  hasBody: boolean;
  bodyHasReference: boolean;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, unknown>;
}

interface JsonSchema {
  properties?: Record<string, JsonSchema>;
  [key: string]: unknown;
}

// Imported rather than read from disk, so the bundle carries it. A fresh copy
// each time, as reading the file gave, so a caller can't change the list for
// the next one.
export function loadGeneratedTools(): GeneratedTool[] {
  return structuredClone(toolsJson) as unknown as GeneratedTool[];
}

// Whether a generated tool changes anything, after the overrides in rules.ts.
export function isWrite(t: Pick<GeneratedTool, "name" | "method">): boolean {
  if (WRITING_GETS.has(t.name)) return true;
  if (READ_ONLY_POSTS.has(t.name)) return false;
  return t.method !== "GET";
}

export function generatedTools({ config, api }: ToolContext): ToolDef[] {
  const wanted = (t: GeneratedTool) => config.toolsets === "all" || config.toolsets.includes(t.toolset);
  const available = (t: GeneratedTool) => (t.api === "business" ? Boolean(config.business) : Boolean(config.enterpriseApiKey));
  const tools: ToolDef[] = [];

  for (const t of loadGeneratedTools()) {
    const write = isWrite(t);
    if (CARD_SECRET_PATHS.some((re) => re.test(t.path)) || REPLACED_TOOLS.has(t.name)) continue;
    if (!wanted(t) || !available(t) || (write && !config.allowWrites)) continue;

    const inputSchema = structuredClone(t.inputSchema) as JsonSchema;
    const headerKey = write && t.api === "enterprise";
    // Business routes that take the key in the body rather than a header.
    const bodyKey = write && t.api === "business" && Boolean(inputSchema.properties?.body?.properties?.idempotency_key);
    const fillReference = write && t.bodyHasReference;

    let description = `${t.description}\n\n${t.method} ${t.path}`;
    if (fillReference) description += "\n\nIf you leave out body.reference, one is generated and returned as reference_used, on success and on error. Send that same reference when you retry.";
    if (headerKey) {
      description += "\n\nIf you leave out idempotency_key, one is generated and returned as idempotency_key_used, on success and on error. Send that same key when you retry.";
      inputSchema.properties = { ...inputSchema.properties, idempotency_key: { type: "string", description: "Idempotency-Key header. Reuse the same value when retrying." } };
    }
    if (bodyKey) description += "\n\nIf you leave out body.idempotency_key, one is generated and returned as idempotency_key_used, on success and on error. Send that same key when you retry.";
    if (write && config.production) description += "\n\nPRODUCTION credentials may be in use: this can move real money. Confirm with the user first.";
    if (!write && isSensitiveRead(t)) {
      description += t.api === "enterprise"
        ? "\n\nReturns your organization's real data, so it needs the --production flag. Don't repeat more of it than the user needs."
        : "\n\nReturns account data. On live credentials it needs the --production flag. Don't repeat more of it than the user needs.";
    }

    const annotations = {
      ...t.annotations,
      readOnlyHint: !write,
      ...(DESTRUCTIVE_TOOLS.has(t.name) ? { destructiveHint: true } : {}),
    };

    tools.push({
      name: t.name,
      description,
      inputSchema,
      annotations,
      write,
      api: t.api,
      ...(t.name === "payouts_finalize" ? { confirmDetails: (args) => payoutQuoteDetails(api, args.quoteId) } : {}),
      async run(args) {
        let path = t.path;
        for (const p of t.pathParams) path = path.replace(`{${p}}`, segment(p, args[p]));
        const query = Object.fromEntries(t.queryParams.filter((q) => args[q] !== undefined).map((q) => [q, args[q]]));
        if (t.hasBody && args.body !== undefined && (typeof args.body !== "object" || args.body === null || Array.isArray(args.body))) {
          throw new ToolError({ error: "body must be a JSON object." });
        }
        let body: Record<string, unknown> | undefined = t.hasBody ? args.body : undefined;
        // Made before the request and returned on errors too, so a retry
        // after a failure or timeout sends the same values.
        const used: { reference_used?: string; idempotency_key_used?: string } = {};
        if (fillReference) {
          body = { ...body, reference: orNew(body?.reference, "mcp") };
          used.reference_used = body.reference as string;
        }
        if (headerKey) used.idempotency_key_used = orNew(args.idempotency_key);
        if (bodyKey) {
          body = { ...body, idempotency_key: orNew(body?.idempotency_key) };
          used.idempotency_key_used = body.idempotency_key as string;
        }
        const res = await withContext(used, () =>
          api.call(t.api, t.method, path, { query, body, write, idempotencyKey: headerKey ? used.idempotency_key_used : undefined }),
        );
        return Object.keys(used).length ? { ...used, status: res.status, response: res.body } : res.body;
      },
    });
  }
  return tools;
}
