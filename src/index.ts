#!/usr/bin/env node
// Local MCP server for the Bitnob API. Talks to the client over stdio, so
// stdout is the protocol: log only to stderr, and never log credentials.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { checkAllowTools, checkToolsets, parseConfig } from "./config.js";
import { createServer, knownToolNames, loadGeneratedTools } from "./server.js";

const config = parseConfig(process.argv.slice(2), process.env);
checkToolsets(config.toolsets, loadGeneratedTools().map((t) => t.toolset));
checkAllowTools(config.allowTools, knownToolNames());
if (config.allowTools?.length && !config.production) {
  console.error("bitnob-mcp: --allow-tools only applies with --production. Without it, changes need sandbox credentials and nothing is locked.");
}

if (config.listToolsets) {
  const counts = new Map<string, number>();
  for (const t of loadGeneratedTools()) counts.set(t.toolset, (counts.get(t.toolset) ?? 0) + 1);
  for (const [name, count] of counts) console.log(`${name.padEnd(32)} ${count} tools`);
  process.exit(0);
}

if (!config.business && !config.enterpriseApiKey) {
  console.error("bitnob-mcp: set BITNOB_CLIENT_ID and BITNOB_CLIENT_SECRET (or BITNOB_ENTERPRISE_API_KEY).");
  process.exit(1);
}

const { server, tools, locked } = createServer(config);
await server.connect(new StdioServerTransport());
console.error(
  `bitnob-mcp: ${tools.length} tools; writes ${config.allowWrites ? "on" : "off"}; production ${config.production ? "allowed" : "not allowed"}` +
    (locked.length ? `; ${locked.length} destructive tools locked (unlock with --allow-tools).` : "."),
);
