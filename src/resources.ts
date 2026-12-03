// The skill's reference files as MCP resources, for clients without skills
// support. npm run copy-skill puts them in ./skill. The bundle
// (scripts/bundle.mjs) carries their text inside it as __BITNOB_SKILL__, so
// the single-file release needs no skill folder. The unbundled build reads
// ./skill from disk.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ListResourcesRequestSchema, ReadResourceRequestSchema } from "@modelcontextprotocol/sdk/types.js";

declare const __BITNOB_SKILL__: Record<string, string> | undefined;

// Every .md file under dir, keyed by its path relative to dir, in sorted
// order. scripts/bundle.mjs builds the embedded copy the same way.
function readSkillDir(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const full = join(d, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith(".md")) out[relative(dir, full).split("\\").join("/")] = readFileSync(full, "utf8");
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

export function registerSkillResources(server: Server) {
  const skill = typeof __BITNOB_SKILL__ === "undefined"
    ? readSkillDir(join(dirname(fileURLToPath(import.meta.url)), "..", "skill"))
    : __BITNOB_SKILL__;
  const files = Object.keys(skill);

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: files.map((f) => ({
      uri: `bitnob://skill/${f}`,
      name: f === "SKILL.md" ? "Bitnob skill" : `Bitnob ${f.replace("references/", "").replace(".md", "")} reference`,
      mimeType: "text/markdown",
    })),
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
    const file = req.params.uri.replace("bitnob://skill/", "");
    if (!Object.hasOwn(skill, file)) throw new Error(`Unknown resource ${req.params.uri}`);
    return { contents: [{ uri: req.params.uri, mimeType: "text/markdown", text: skill[file] }] };
  });
}
