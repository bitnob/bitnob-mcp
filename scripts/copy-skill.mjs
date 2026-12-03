// Copies the Bitnob skill into ./skill so the server can serve its files as
// MCP resources. Run after the skill changes:
//   node scripts/copy-skill.mjs [path to bitnob-skills/skills/bitnob]
import { cpSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";

const source = process.argv[2] ?? "../bitnob-skills/skills/bitnob";
// Check before deleting the current copy, so a wrong path doesn't leave the
// server with no skill files.
if (!existsSync(join(source, "SKILL.md"))) {
  console.error(`${source} has no SKILL.md. Pass the path to bitnob-skills/skills/bitnob.`);
  process.exit(1);
}
const target = new URL("../skill/", import.meta.url);
rmSync(target, { recursive: true, force: true });
cpSync(source, target, { recursive: true });
console.log(`copied ${source} to skill/`);
