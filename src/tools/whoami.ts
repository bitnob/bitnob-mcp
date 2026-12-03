import { data, type WhoAmI } from "../responses.js";
import type { ToolContext, ToolDef } from "./types.js";

export function whoamiTool({ config, api }: ToolContext): ToolDef | undefined {
  if (!config.business) return undefined;
  return {
    name: "whoami",
    description: "Shows which Bitnob account the server is using, whether the credentials are sandbox or production, and what the server is allowed to do. Call this first.",
    inputSchema: { type: "object", properties: {} },
    annotations: { title: "Who am I", readOnlyHint: true, openWorldHint: true },
    write: false,
    api: "business",
    async run() {
      const res = await api.call("business", "GET", "/api/whoami");
      return {
        account: data<WhoAmI>(res, "GET /api/whoami"),
        server: {
          writes_enabled: config.allowWrites,
          production_allowed: config.production,
          // With --production, the destructive tools the user unlocked. Each
          // asks the user to confirm calls that could use real funds.
          ...(config.production ? { destructive_tools_allowed: config.allowTools ?? [] } : {}),
          toolsets: config.toolsets,
          enterprise_api: Boolean(config.enterpriseApiKey),
        },
      };
    },
  };
}
