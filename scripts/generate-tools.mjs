// Generates the MCP tool list from the Bitnob OpenAPI specs.
//
//   node scripts/generate-tools.mjs <dir with bitnob-api-v2.openapi.json and bitnob-platform.openapi.json>
//   node scripts/generate-tools.mjs --check <dir>   exits 1 if tools.json is out of date
//
// Writes src/generated/tools.json. Each operation becomes one tool, named
// from its operationId and grouped into a toolset by its first tag. Path and
// query parameters become top-level inputs, and the request body goes under
// `body`. $refs are resolved inline; examples and vendor extensions are
// dropped to keep the tool list small.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const check = process.argv[2] === "--check";
const specDir = process.argv[check ? 3 : 2];
if (!specDir) {
  console.error("usage: node scripts/generate-tools.mjs [--check] <spec dir>");
  process.exit(1);
}

// Things the generator leaves out. Each is printed, so a spec change that
// drops something a tool needs doesn't go unnoticed.
const warnings = [];
const warn = (message) => warnings.push(message);

const apis = [
  { api: "business", file: "bitnob-api-v2.openapi.json", prefix: "", toolsetPrefix: "" },
  { api: "enterprise", file: "bitnob-platform.openapi.json", prefix: "enterprise_", toolsetPrefix: "enterprise-" },
];

const snake = (s) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").toLowerCase();
const slug = (s) => s.split("/")[0].trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const trim = (s, n) => {
  const text = (s ?? "").replace(/\s+/g, " ").trim();
  return text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text;
};

function resolver(spec, file) {
  const lookup = (ref) => {
    const found = ref.replace(/^#\//, "").split("/").reduce((o, k) => o?.[k], spec);
    if (found === undefined) warn(`${file}: unresolved $ref ${ref}, left out`);
    return found;
  };
  function resolve(schema, depth = 0, seen = new Set()) {
    if (!schema || typeof schema !== "object") return schema;
    if (Array.isArray(schema)) return schema.map((s) => resolve(s, depth, seen));
    if (schema.$ref) {
      if (seen.has(schema.$ref) || depth > 8) return { type: "object", description: "See the API reference." };
      return resolve(lookup(schema.$ref), depth + 1, new Set([...seen, schema.$ref]));
    }
    const out = {};
    for (const [key, value] of Object.entries(schema)) {
      if (key === "example" || key === "examples" || key.startsWith("x-") || key === "readOnly" || key === "xml") continue;
      if (key === "description") out.description = trim(value, 300);
      else if (key === "properties") {
        out.properties = {};
        for (const [name, prop] of Object.entries(value)) {
          if (prop?.readOnly) continue;
          out.properties[name] = resolve(prop, depth + 1, seen);
        }
      } else out[key] = resolve(value, depth + 1, seen);
    }
    return out;
  }
  return resolve;
}

// Routes that return full card numbers or CVVs. These never become tools:
// card data must not reach the AI's context or the transcript (PCI DSS 3.3).
// server.ts refuses them too, in case tools.json is edited by hand.
export const CARD_SECRET_PATHS = [/^\/api\/cards\/\{[^}]+\}\/(secure|details)$/];

const upperName = (method, path) => `${method.toUpperCase()} ${path}`;

const tools = [];
for (const { api, file, prefix, toolsetPrefix } of apis) {
  const spec = JSON.parse(readFileSync(join(specDir, file), "utf8"));
  const resolve = resolver(spec, file);
  for (const [path, item] of Object.entries(spec.paths)) {
    if (CARD_SECRET_PATHS.some((re) => re.test(path))) {
      console.log(`skipped ${path}: returns card numbers or CVVs`);
      continue;
    }
    for (const method of ["get", "post", "put", "patch", "delete"]) {
      const op = item[method];
      if (!op) continue;
      const params = [...(item.parameters ?? []), ...(op.parameters ?? [])].map((p) => resolve(p));
      const properties = {};
      const required = [];
      const pathParams = [];
      const queryParams = [];
      for (const p of params) {
        if (p.in !== "path" && p.in !== "query") {
          // Headers are set by the server (Idempotency-Key) or not needed.
          warn(`${upperName(method, path)}: ${p.in} parameter ${p.name} isn't an input`);
          continue;
        }
        properties[p.name] = { ...(resolve(p.schema) ?? { type: "string" }), ...(p.description ? { description: trim(p.description, 300) } : {}) };
        if (p.in === "path") pathParams.push(p.name);
        else queryParams.push(p.name);
        if (p.required || p.in === "path") required.push(p.name);
      }
      const bodySchema = resolve(op.requestBody?.content?.["application/json"]?.schema);
      if (op.requestBody && !bodySchema) warn(`${upperName(method, path)}: request body has no JSON schema, so the tool takes no body`);
      const hasBody = Boolean(bodySchema);
      if (hasBody) {
        properties.body = { ...bodySchema, description: trim(`Request body. ${bodySchema.description ?? ""}`, 300) };
        if (op.requestBody.required) required.push("body");
      }
      const bodyHasReference = Boolean(bodySchema?.properties?.reference);
      const upper = method.toUpperCase();
      tools.push({
        name: `${prefix}${snake(op.operationId)}`,
        api,
        method: upper,
        path,
        toolset: `${toolsetPrefix}${slug(op.tags?.[0] ?? "other")}`,
        description: trim([op.summary, op.description].filter(Boolean).join(". "), 900),
        pathParams,
        queryParams,
        hasBody,
        bodyHasReference,
        inputSchema: { type: "object", properties, ...(required.length ? { required } : {}) },
        annotations: {
          title: op.summary ?? op.operationId,
          readOnlyHint: upper === "GET",
          destructiveHint: upper === "DELETE",
          idempotentHint: upper === "GET" || upper === "PUT" || upper === "DELETE",
          openWorldHint: true,
        },
      });
    }
  }
}

const names = new Set();
for (const t of tools) {
  if (names.has(t.name)) throw new Error(`duplicate tool name ${t.name}`);
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(t.name)) throw new Error(`bad tool name ${t.name}`);
  names.add(t.name);
}

// Header parameters are expected on many routes; list them once each.
const headerNames = new Map();
for (const w of warnings.filter((w) => w.includes("header parameter"))) {
  const name = w.match(/header parameter (\S+)/)[1];
  headerNames.set(name, (headerNames.get(name) ?? 0) + 1);
}
for (const [name, count] of headerNames) console.warn(`warning: header ${name} left out of ${count} operations`);
for (const w of warnings.filter((w) => !w.includes("header parameter"))) console.warn(`warning: ${w}`);

const output = JSON.stringify(tools, null, 1) + "\n";
const target = new URL("../src/generated/tools.json", import.meta.url);
if (check) {
  const current = existsSync(target) ? readFileSync(target, "utf8") : "";
  if (current !== output) {
    console.error("src/generated/tools.json is out of date with these specs. Run: npm run generate -- <spec dir>");
    process.exit(1);
  }
  console.log("src/generated/tools.json is up to date.");
  process.exit(0);
}
mkdirSync(new URL("../src/generated/", import.meta.url), { recursive: true });
writeFileSync(target, output);
const toolsets = {};
for (const t of tools) toolsets[t.toolset] = (toolsets[t.toolset] ?? 0) + 1;
console.log(`${tools.length} tools in ${Object.keys(toolsets).length} toolsets`);
console.log(Object.entries(toolsets).map(([k, v]) => `${k} ${v}`).join(", "));
