// The release file: copies dist/index.js on its own into an empty directory,
// with no node_modules and no skill folder, the way users get it from a
// GitHub release or the plugin. Checks it runs there and
// serves exactly what the unbundled build serves.
//
//   npm run test:offline

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const env = { PATH: process.env.PATH, BITNOB_CLIENT_ID: "x", BITNOB_CLIENT_SECRET: "y", BITNOB_ENTERPRISE_API_KEY: "z", BITNOB_MCP_LOG: "off" };

let dir, file;

before(() => {
  dir = mkdtempSync(join(tmpdir(), "bitnob-mcp-release-"));
  file = join(dir, "bitnob-mcp.js");
  copyFileSync("dist/index.js", file);
});
after(() => rmSync(dir, { recursive: true, force: true }));

async function snapshot(entry, args) {
  const client = new Client({ name: "bundle-test", version: "0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [entry, ...args], env, stderr: "ignore", cwd: dir }));
  const tools = (await client.listTools()).tools;
  const resources = (await client.listResources()).resources;
  const skill = await client.readResource({ uri: "bitnob://skill/SKILL.md" });
  const version = client.getServerVersion().version;
  await client.close();
  return { tools, resources, skill: skill.contents[0].text, version };
}

describe("the release file", () => {
  test("is alone in its directory", () => {
    assert.deepEqual(readdirSync(dir), ["bitnob-mcp.js"]);
  });

  test("names the license of every bundled package", () => {
    const licenses = readFileSync("dist/THIRD_PARTY_LICENSES.md", "utf8");
    for (const name of ["@modelcontextprotocol/sdk", "zod", "ajv"]) assert.match(licenses, new RegExp(`## ${name.replace("/", "\\/")} `));
  });

  test("runs alone, and serves what the unbundled build serves, skill included", async () => {
    for (const args of [[], ["--toolsets", "all", "--allow-writes"], ["--toolsets", "all", "--allow-writes", "--production", "--allow-tools", "payouts_finalize"]]) {
      const bundled = await snapshot(file, args);
      const source = await snapshot(join(process.cwd(), "build/index.js"), args);
      assert.ok(bundled.tools.length > 0, `no tools with ${args.join(" ")}`);
      assert.deepEqual(bundled.tools, source.tools, `tools differ with ${args.join(" ") || "the defaults"}`);
      assert.ok(bundled.resources.length > 1, "no skill resources");
      assert.deepEqual(bundled.resources, source.resources);
      assert.equal(bundled.skill, source.skill);
      assert.equal(bundled.version, JSON.parse(readFileSync("package.json", "utf8")).version);
    }
  });

  test("the CLI works from the release file", () => {
    const r = spawnSync(process.execPath, [file, "--list-toolsets"], { encoding: "utf8", env: { PATH: process.env.PATH }, cwd: dir });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^balances\s+\d+ tools$/m);
    const bad = spawnSync(process.execPath, [file, "--toolsets", "nope"], { encoding: "utf8", env: { PATH: process.env.PATH }, cwd: dir });
    assert.equal(bad.status, 2);
  });
});
