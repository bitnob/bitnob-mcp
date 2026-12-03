// Asks the person at the MCP client to confirm a destructive call before it
// runs, through an MCP elicitation prompt. The AI can't answer it: the
// client shows it to the person and returns their choice.

import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { failureReason, ToolError } from "./errors.js";
import type { ToolDef } from "./tools/types.js";

// Long enough for a person to read the prompt and decide.
const CONFIRM_TIMEOUT_MS = 5 * 60_000;
// The prompt shows every argument in full. Cutting it to fit could hide the
// amount or the destination, so a call too long to show is refused instead.
export const MAX_SUMMARY_CHARS = 2_000;

interface Schema {
  properties?: Record<string, Schema>;
  allOf?: Schema[];
  oneOf?: Schema[];
  anyOf?: Schema[];
  items?: Schema;
  additionalProperties?: unknown;
}

// Arguments that aren't in the tool's schema. They'd show in the prompt but
// not be sent, so a made-up "amount" could sit above the real one. An object
// whose schema lists no properties (free-form metadata, a beneficiary) or
// allows others can hold anything.
export function unknownArguments(schema: Schema | undefined, value: unknown, path = ""): string[] {
  if (!schema || !value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap((v, i) => unknownArguments(schema.items, v, `${path}[${i}]`));
  const parts = [schema, ...(schema.allOf ?? []), ...(schema.oneOf ?? []), ...(schema.anyOf ?? [])];
  const known: Record<string, Schema> = Object.assign({}, ...parts.map((s) => s.properties ?? {}));
  // At the top level an empty schema means the tool takes no arguments.
  const open = parts.some((s) => s.additionalProperties) || (path !== "" && !Object.keys(known).length);
  return Object.entries(value).flatMap(([key, v]) => {
    const at = path ? `${path}.${key}` : key;
    if (Object.hasOwn(known, key)) return unknownArguments(known[key], v, at);
    return open ? [] : [at];
  });
}

// Shows every character that isn't printable ASCII as \uXXXX, so
// text-direction marks, zero-width characters and lookalike letters can't
// disguise an address.
const visible = (json: string) => json.replace(/[^\n\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

function summary(tool: ToolDef, args: Record<string, unknown>): string {
  const json = visible(JSON.stringify(args, null, 2));
  if (json.length > MAX_SUMMARY_CHARS) {
    throw new ToolError({
      error: `${tool.name}'s arguments are too long to show in full in the confirmation prompt (${json.length} characters, the limit is ${MAX_SUMMARY_CHARS}). Nothing was sent.`,
      next_step: "Tell the user. Send only the fields the call needs, without long notes or descriptions.",
    });
  }
  return json;
}

export async function confirmWithUser(server: Server, tool: ToolDef, args: Record<string, unknown>, signal?: AbortSignal) {
  if (!server.getClientCapabilities()?.elicitation) {
    throw new ToolError({
      error: `${tool.name} can use real funds, so the user has to confirm it, and this MCP client can't show a confirmation prompt (MCP elicitation). Nothing was sent.`,
      next_step: "Tell the user. They need an MCP client that supports elicitation to run this tool in production.",
    });
  }
  const title = typeof tool.annotations.title === "string" ? tool.annotations.title : tool.name;
  const unknown = unknownArguments(tool.inputSchema as Schema, args);
  if (unknown.length) {
    throw new ToolError({
      error: `${tool.name} doesn't take these arguments: ${unknown.join(", ").slice(0, 500)}. Nothing was sent.`,
      next_step: "Send only the arguments in the tool's schema.",
    });
  }
  const facts = await tool.confirmDetails?.(args);
  const details = summary(tool, facts ? { ...args, "from Bitnob": facts } : args);
  let result;
  try {
    result = await server.elicitInput(
      {
        message: `Bitnob, production: ${title} (${tool.name}). This can move real money or can't be undone. Check the details before you confirm.\n\n${details}`,
        requestedSchema: {
          type: "object",
          properties: {
            confirm: { type: "boolean", title: "Run it", description: `Run ${tool.name} with these details.` },
          },
          required: ["confirm"],
        },
      },
      { signal, timeout: CONFIRM_TIMEOUT_MS },
    );
  } catch (error) {
    throw new ToolError({ error: `The confirmation prompt didn't complete: ${failureReason(error)}. Nothing was sent.` });
  }
  if (result.action !== "accept" || result.content?.confirm !== true) {
    throw new ToolError({
      error: `The user didn't confirm ${tool.name}. Nothing was sent.`,
      next_step: "Don't call it again unless the user asks you to.",
    });
  }
  // What was confirmed must still be true: another call could have changed it
  // while the prompt was open.
  if (facts && JSON.stringify(await tool.confirmDetails?.(args)) !== JSON.stringify(facts)) {
    throw new ToolError({ error: `The details changed while the user was confirming ${tool.name}. Nothing was sent.`, next_step: "Show the user the new details and ask again." });
  }
}
