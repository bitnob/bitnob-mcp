// Bundles the server into dist/index.js, the single file each release ships.
// Its dependencies and the skill's text are inside it, so it runs on its own:
// users run exactly the third-party code that was built and tested.
//
//   node scripts/bundle.mjs      (run by npm run build, after tsc)
//
// Also writes dist/THIRD_PARTY_LICENSES.md with the license of every package
// in the bundle, since their licenses require shipping the notice.

import { build } from "esbuild";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const root = join(dirname(new URL(import.meta.url).pathname), "..");
const out = join(root, "dist");
rmSync(out, { recursive: true, force: true });
mkdirSync(out);

// The skill's .md files, keyed by path relative to skill/, in sorted order:
// the same map src/resources.ts reads from disk in the unbundled build.
const skillDir = join(root, "skill");
if (!existsSync(join(skillDir, "SKILL.md"))) {
  console.error("skill/SKILL.md is missing. Run npm run copy-skill first.");
  process.exit(1);
}
const skill = {};
const walk = (d) => {
  for (const name of readdirSync(d).sort()) {
    const full = join(d, name);
    if (statSync(full).isDirectory()) walk(full);
    else if (name.endsWith(".md")) skill[relative(skillDir, full).split("\\").join("/")] = readFileSync(full, "utf8");
  }
};
walk(skillDir);

const result = await build({
  entryPoints: [join(root, "src/index.ts")],
  outfile: join(out, "index.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  // Readable, not minified, so anyone can check what the package runs.
  minify: false,
  legalComments: "eof",
  metafile: true,
  // Some bundled packages are CommonJS and call require() for Node's own
  // modules, which an ES module doesn't have.
  banner: { js: 'import { createRequire as __bitnobCreateRequire } from "node:module"; const require = __bitnobCreateRequire(import.meta.url);' },
  define: {
    __BITNOB_SKILL__: JSON.stringify(skill),
    __BITNOB_MCP_VERSION__: JSON.stringify(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version),
  },
  logLevel: "warning",
});

// Every package with code in the bundle, from the inputs esbuild used.
const packages = new Map();
for (const input of Object.keys(result.metafile.inputs)) {
  const m = /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input);
  if (!m) continue;
  const dir = join(root, input.slice(0, input.indexOf(m[0]) + m[0].length));
  if (packages.has(dir)) continue;
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const licenseFile = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
  packages.set(dir, {
    name: pkg.name,
    version: pkg.version,
    license: typeof pkg.license === "string" ? pkg.license : pkg.license?.type ?? "see the package",
    text: licenseFile ? readFileSync(join(dir, licenseFile), "utf8").trim() : undefined,
  });
}
const sorted = [...packages.values()].sort((a, b) => a.name.localeCompare(b.name));
const missing = sorted.filter((p) => !p.text);
if (missing.length) {
  console.error(`No license file in: ${missing.map((p) => p.name).join(", ")}`);
  process.exit(1);
}
writeFileSync(
  join(out, "THIRD_PARTY_LICENSES.md"),
  "# Third-party licenses\n\ndist/index.js includes code from these packages.\n\n" +
    sorted.map((p) => `## ${p.name} ${p.version} (${p.license})\n\n\`\`\`\n${p.text}\n\`\`\`\n`).join("\n"),
);

const kb = (readFileSync(join(out, "index.js")).length / 1024).toFixed(0);
console.log(`dist/index.js: ${kb} KB, ${sorted.length} bundled packages: ${sorted.map((p) => p.name).join(", ")}`);
