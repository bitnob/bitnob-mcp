// Builds the MCP server: the tools, the gate in front of writes, and the
// skill resources.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { createApi } from "./api.js";
import { confirmWithUser } from "./confirm.js";
import type { Config } from "./config.js";
import { errorPayload } from "./errors.js";
import { text } from "./format.js";
import { toolContext, VERSION } from "./log.js";
import { registerSkillResources } from "./resources.js";
import { isSensitiveRead } from "./rules.js";
import { generatedTools } from "./tools/generated.js";
import { issueCardTool } from "./tools/issue-card.js";
import { payoutTool } from "./tools/payout.js";
import { simulateDepositTool } from "./tools/simulate-deposit.js";
import type { ToolContext, ToolDef } from "./tools/types.js";
import { verifyWebhookTool } from "./tools/verify-webhook.js";
import { whoamiTool } from "./tools/whoami.js";

export { DESTRUCTIVE_TOOLS, isSensitiveRead, OPEN_READS, READ_ONLY_POSTS, REPLACED_TOOLS, WRITING_GETS } from "./rules.js";
export { isWrite, loadGeneratedTools, type GeneratedTool } from "./tools/generated.js";

const INSTRUCTIONS =
  "Tools for the Bitnob API. Call whoami first to see whether you're on sandbox or production and what's allowed. " +
  "Before writing code or moving money, read the bitnob://skill/SKILL.md resource and the reference file for the product. " +
  "Amount formats differ by product (see bitnob://skill/references/amounts.md). Never invent a reference on retry: reuse reference_used. " +
  "Never fetch, ask for or repeat full card numbers or CVVs: this server has no tool that returns them.";

function buildTools(ctx: ToolContext): ToolDef[] {
  const handWritten = [whoamiTool(ctx), verifyWebhookTool(ctx), payoutTool(ctx), issueCardTool(ctx), simulateDepositTool(ctx)];
  return [...generatedTools(ctx), ...handWritten.filter((t): t is ToolDef => Boolean(t))];
}

// Every tool name the server can load, for checking --allow-tools.
export function knownToolNames(): string[] {
  const config: Config = { business: { clientId: "", clientSecret: "" }, enterpriseApiKey: "-", toolsets: "all", allowWrites: true, production: false };
  return buildTools({ config, api: createApi(config) }).map((t) => t.name);
}

const isDestructive = (t: ToolDef) => t.write && t.annotations.destructiveHint === true;

export function createServer(config: Config) {
  const api = createApi(config);
  const built = buildTools({ config, api });

  // With --production, destructive tools load only when named in
  // --allow-tools. A locked tool answers with how to unlock it rather than
  // "Unknown tool", so the AI can tell the user instead of looking for
  // another way.
  const allowed = new Set(config.allowTools ?? []);
  const locked = new Set<string>();
  const tools: ToolDef[] = [];
  for (const t of built) {
    if (config.production && isDestructive(t) && !allowed.has(t.name)) {
      locked.add(t.name);
      continue;
    }
    if (config.production && isDestructive(t)) {
      t.description += "\n\nThe user is asked to confirm each call that could use real funds. If they don't, nothing is sent.";
    }
    tools.push(t);
  }

  const byName = new Map<string, ToolDef>();
  for (const t of tools) {
    if (byName.has(t.name)) throw new Error(`Two tools are named ${t.name}. Rename the hand-written one.`);
    byName.set(t.name, t);
  }

  // Whether a call could use real funds: always on the Enterprise API, and
  // on the Business API unless the credentials are known to be sandbox.
  async function mayUseRealFunds(t: ToolDef): Promise<boolean> {
    if (t.api === "enterprise") return true;
    try {
      return (await api.businessEnvironment()) !== "sandbox";
    } catch {
      return true;
    }
  }

  const server = new Server({ name: "bitnob", version: VERSION }, { capabilities: { tools: {}, resources: {} }, instructions: INSTRUCTIONS });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema: inputSchema as Tool["inputSchema"], annotations })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const tool = byName.get(req.params.name);
    if (!tool && locked.has(req.params.name)) {
      const name = req.params.name;
      return {
        isError: true,
        content: [{ type: "text" as const, text: text({
          error: `${name} is locked. With --production, tools that move money, cancel or disable something, or rotate a secret load only when named in --allow-tools. Nothing was sent.`,
          next_step: `Tell the user. Only they can unlock it, by restarting the server with --allow-tools ${name}.`,
        }) }],
      };
    }
    if (!tool) return { isError: true, content: [{ type: "text" as const, text: `Unknown tool ${req.params.name}` }] };
    // Every API call made while this tool runs is logged under its name, and
    // stops when the client cancels the call.
    return toolContext.run({ tool: tool.name, signal: extra.signal }, async () => {
      try {
        const args = (req.params.arguments ?? {}) as Record<string, any>;
        if (tool.write) await api.assertWritesAllowed(tool.api);
        else if (isSensitiveRead(tool)) await api.assertSensitiveReadAllowed(tool.name, tool.api);
        if (isDestructive(tool) && (await mayUseRealFunds(tool))) await confirmWithUser(server, tool, args, extra.signal);
        const result = await tool.run(args);
        return { content: [{ type: "text" as const, text: text(result) }] };
      } catch (error) {
        return { isError: true, content: [{ type: "text" as const, text: text(errorPayload(error)) }] };
      }
    });
  });

  registerSkillResources(server);
  return { server, tools, locked: [...locked] };
}
