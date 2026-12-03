// Offline tests of the safety gates. No credentials or network: fetch is
// stubbed, and the server runs in-process over an in-memory transport.
//
//   npm run test:offline

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { afterEach, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createServer, DESTRUCTIVE_TOOLS, isWrite, knownToolNames, loadGeneratedTools, OPEN_READS, READ_ONLY_POSTS, REPLACED_TOOLS, WRITING_GETS } from "../../build/server.js";
import { MAX_SUMMARY_CHARS } from "../../build/confirm.js";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";

// Quiet by default; captureLog turns the log on while it listens.
process.env.BITNOB_MCP_LOG = "off";

const realFetch = globalThis.fetch;
afterEach(() => (globalThis.fetch = realFetch));

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// Routes requests to handler(method, path, body, headers) and records them.
function stubFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    const call = { method: init.method ?? "GET", path: u.pathname, body, headers: init.headers ?? {} };
    calls.push(call);
    if (call.path === "/api/whoami") return json(200, { data: { environment: "sandbox" } });
    return handler(call);
  };
  return calls;
}

const baseConfig = {
  business: { clientId: "test-id", clientSecret: "test-secret" },
  toolsets: "all",
  allowWrites: true,
  production: false,
};

async function connect(config) {
  const { server } = createServer({ ...baseConfig, ...config });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "offline-test", version: "0.0.0" });
  await client.connect(b);
  return client;
}

const parse = (result) => JSON.parse(result.content[0].text);

describe("boolean flags", () => {
  const parse = (...args) => {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e",
      `import { parseConfig } from "./build/config.js"; const c = parseConfig(${JSON.stringify(args)}, {}); console.log(JSON.stringify({ w: c.allowWrites, p: c.production }));`,
    ], { encoding: "utf8" });
    return { status: r.status, out: r.status === 0 ? JSON.parse(r.stdout) : undefined };
  };

  test("=false turns a flag off", () => {
    assert.deepEqual(parse("--production=false", "--allow-writes=false").out, { w: false, p: false });
  });
  test("bare and =true turn a flag on", () => {
    assert.deepEqual(parse("--production", "--allow-writes=true").out, { w: true, p: true });
  });
  test("any other value exits 2", () => {
    for (const v of ["--production=no", "--allow-writes=0", "--production="]) assert.equal(parse(v).status, 2, v);
  });
});

describe("card numbers and CVVs", () => {
  test("no tool returns them, whatever the toolsets and flags", async () => {
    stubFetch(() => json(200, {}));
    for (const config of [{ toolsets: ["cards"], allowWrites: false }, { toolsets: "all", production: true }]) {
      const client = await connect(config);
      const { tools } = await client.listTools();
      assert.ok(tools.some((t) => t.name === "cards_get"), "cards toolset didn't load");
      assert.ok(!tools.some((t) => /^[A-Z]+ \/api\/cards\/\{[^}]+\}\/(secure|details)$/m.test(t.description)), "a card-secret route loaded");
      assert.ok(!tools.some((t) => t.name === "cards_get_secure_details"));
      await client.close();
    }
  });
});

describe("references on failed writes", () => {
  test("a generated write returns reference_used on a 5xx, marked outcome unknown", async () => {
    const calls = stubFetch(() => json(502, { message: "bad gateway" }));
    const client = await connect({});
    const result = await client.callTool({ name: "payouts_create_quote", arguments: { body: { from_asset: "USDT" } } });
    assert.ok(result.isError);
    const out = parse(result);
    assert.match(out.reference_used, /^mcp-/);
    assert.equal(calls.at(-1).body.reference, out.reference_used);
    assert.match(out.outcome, /^unknown/);
  });

  test("a generated write returns reference_used when there's no response", async () => {
    stubFetch(() => { throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }); });
    const client = await connect({});
    const out = parse(await client.callTool({ name: "payouts_create_quote", arguments: { body: { reference: "mine-1" } } }));
    assert.equal(out.reference_used, "mine-1");
    assert.match(out.error, /ECONNRESET/);
    assert.match(out.outcome, /^unknown/);
  });

  test("a 4xx isn't marked outcome unknown", async () => {
    stubFetch(() => json(400, { code: "VALIDATION_ERROR", message: "bad" }));
    const client = await connect({});
    const out = parse(await client.callTool({ name: "payouts_create_quote", arguments: { body: {} } }));
    assert.match(out.reference_used, /^mcp-/);
    assert.equal(out.outcome, undefined);
  });

  test("payout_quote_and_initialize returns quote_id and reference when initialize fails, and resumes from quote_id", async () => {
    const quote = { quote_id: "QT_1", id: "p1", from_asset: "USDT", amount: "1" };
    let calls = stubFetch(({ method, path }) => {
      if (method === "POST" && path === "/api/payouts/quotes") return json(200, { data: { payout: quote } });
      return json(400, { code: "INVALID_BENEFICIARY", message: "bad beneficiary" });
    });
    const client = await connect({});
    const args = { from_asset: "USDT", to_currency: "KES", country: "KE", amount: "1", beneficiary: {}, payment_reason: "test" };
    const out = parse(await client.callTool({ name: "payout_quote_and_initialize", arguments: args }));
    assert.equal(out.quote_id, "QT_1");
    assert.match(out.reference_used, /^mcp-/);

    calls = stubFetch(({ method, path }) => {
      if (method === "GET" && path === "/api/payouts/quotes/QT_1") return json(200, { data: { payout: quote } });
      if (method === "POST" && path === "/api/payouts/QT_1/initialize") return json(200, { data: { payout: { status: "INITIATED" } } });
      return json(500, {});
    });
    const retry = await client.callTool({ name: "payout_quote_and_initialize", arguments: { ...args, quote_id: "QT_1", reference: out.reference_used } });
    assert.ok(!retry.isError, retry.content[0].text);
    assert.ok(!calls.some((c) => c.path === "/api/payouts/quotes" && c.method === "POST"), "requested a second quote");
    assert.equal(calls.find((c) => c.path.endsWith("/initialize")).body.reference, out.reference_used);
  });

  test("issue_card_for_customer returns right after creating the card, and reports progress on failure", async () => {
    let calls = stubFetch(({ method, path }) => {
      if (method === "POST" && path === "/api/cards/kyc") return json(200, { data: {} });
      if (method === "GET" && path === "/api/cards/kyc/cus_1") return json(200, { data: { normalized_status: "approved" } });
      if (method === "POST" && path === "/api/cards") return json(200, { data: { card: { id: "card_1", status: "pending" } } });
      return json(500, {});
    });
    const client = await connect({});
    const args = { customer_id: "cus_1", employment_status: "employed", occupation: "15-1132", amount_usd: "2" };
    const out = parse(await client.callTool({ name: "issue_card_for_customer", arguments: args }));
    assert.equal(out.card_id, "card_1");
    assert.equal(out.status, "pending");
    assert.match(out.reference_used, /^mcp-/);
    assert.ok(!calls.some((c) => c.path === "/api/cards/card_1"), "polled the card");

    calls = stubFetch(({ method, path }) => {
      if (path.startsWith("/api/cards/kyc")) return json(200, { data: { normalized_status: "approved" } });
      return json(504, {});
    });
    const failed = parse(await client.callTool({ name: "issue_card_for_customer", arguments: args }));
    assert.equal(failed.customer_id, "cus_1");
    assert.match(failed.reference_used, /^mcp-/);
    assert.equal(calls.find((c) => c.path === "/api/cards").body.reference, failed.reference_used);
    assert.match(failed.outcome, /^unknown/);
  });
});

describe("Enterprise idempotency keys", () => {
  const enterprise = { business: undefined, enterpriseApiKey: "test-key", production: true };
  // An Enterprise POST with no path parameters, from the generated list.
  const writeName = loadGeneratedTools().find((t) => t.api === "enterprise" && t.method === "POST" && !t.pathParams.length)?.name;
  const pickWrite = async (client) => (await client.listTools()).tools.find((t) => t.name === writeName);

  test("the key sent is the key returned, on success and on error", async () => {
    let calls = stubFetch(() => json(200, { ok: true }));
    const client = await connect(enterprise);
    const tool = await pickWrite(client);
    assert.ok(tool, "no Enterprise write tool loaded");
    const ok = parse(await client.callTool({ name: tool.name, arguments: { body: {} } }));
    assert.ok(ok.idempotency_key_used);
    assert.equal(calls.at(-1).headers["Idempotency-Key"], ok.idempotency_key_used);

    calls = stubFetch(() => { throw new DOMException("timed out", "TimeoutError"); });
    const failed = parse(await client.callTool({ name: tool.name, arguments: { body: {} } }));
    assert.equal(calls.at(-1).headers["Idempotency-Key"], failed.idempotency_key_used);
    assert.match(failed.error, /timed out/);
    assert.match(failed.outcome, /^unknown/);
  });

  test("a key the caller passes is sent exactly", async () => {
    const calls = stubFetch(() => json(200, {}));
    const client = await connect(enterprise);
    const tool = await pickWrite(client);
    const out = parse(await client.callTool({ name: tool.name, arguments: { body: {}, idempotency_key: "retry-key-1" } }));
    assert.equal(out.idempotency_key_used, "retry-key-1");
    assert.equal(calls.at(-1).headers["Idempotency-Key"], "retry-key-1");
  });
});

describe("verify_webhook_signature", () => {
  const raw = '{"event":"x"}';
  const sign = (secret) => createHmac("sha512", secret).update(raw).digest("hex");

  test("takes no secret argument, so a forged webhook can't bring its own key", async () => {
    stubFetch(() => json(200, {}));
    const client = await connect({ webhookSecret: "real-secret" });
    const tool = (await client.listTools()).tools.find((t) => t.name === "verify_webhook_signature");
    assert.ok(!("secret" in tool.inputSchema.properties));
    const forged = parse(await client.callTool({ name: "verify_webhook_signature", arguments: { raw_body: raw, signature: sign("attacker"), secret: "attacker" } }));
    assert.equal(forged.valid, false);
    const real = parse(await client.callTool({ name: "verify_webhook_signature", arguments: { raw_body: raw, signature: sign("real-secret") } }));
    assert.equal(real.valid, true);
  });

  test("refuses without BITNOB_WEBHOOK_SECRET, even when a secret is passed", async () => {
    const client = await connect({ webhookSecret: undefined });
    const result = await client.callTool({ name: "verify_webhook_signature", arguments: { raw_body: raw, signature: sign("x"), secret: "x" } });
    assert.ok(result.isError);
    assert.match(parse(result).error, /BITNOB_WEBHOOK_SECRET isn't set/);
  });
});

describe("the sandbox check", () => {
  // Like stubFetch, but whoami answers from the given list, one per call.
  function stubWhoami(answers) {
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = new URL(url);
      calls.push({ method: init.method ?? "GET", path: u.pathname });
      if (u.pathname === "/api/whoami") {
        const next = answers.shift();
        if (next instanceof Error) throw next;
        return typeof next === "number" ? json(next, {}) : json(200, { data: { environment: next } });
      }
      return json(200, { data: { payout: { reference: "r" } } });
    };
    return calls;
  }
  const quote = { name: "payouts_create_quote", arguments: { body: {} } };

  test("a failed check isn't cached: the next call checks again and goes through", async () => {
    const calls = stubWhoami([503, "sandbox"]);
    const client = await connect({});
    const first = await client.callTool(quote);
    assert.ok(first.isError);
    assert.match(parse(first).error, /Couldn't check whether these are sandbox credentials: \/api\/whoami returned 503\. Nothing was sent/);
    assert.ok(!calls.some((c) => c.method === "POST"), "a write was sent");
    const second = await client.callTool(quote);
    assert.ok(!second.isError, second.content[0].text);
  });

  test("a network error names its cause", async () => {
    stubWhoami([new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } })]);
    const client = await connect({});
    assert.match(parse(await client.callTool(quote)).error, /fetch failed \(ENOTFOUND\)/);
  });

  test("live credentials are refused without pointing at --production", async () => {
    const calls = stubWhoami(["live"]);
    const client = await connect({});
    const out = parse(await client.callTool(quote));
    assert.match(out.error, /These are live credentials/);
    assert.doesNotMatch(out.error, /Restart the server with --production/);
    assert.ok(!calls.some((c) => c.method === "POST"), "a write was sent");
  });
});

describe("path parameters", () => {
  test(".., . and empty values are refused before anything is sent", async () => {
    for (const quoteId of ["..", ".", ""]) {
      const calls = stubFetch(() => json(200, {}));
      const client = await connect({});
      const result = await client.callTool({ name: "payouts_finalize", arguments: { quoteId } });
      assert.ok(result.isError, quoteId);
      assert.match(parse(result).error, /quoteId/);
      assert.ok(!calls.some((c) => c.method === "POST"), `sent a request for "${quoteId}"`);
    }
  });

  test("other values stay inside their own segment", async () => {
    for (const [cardId, expected] of [["a/b", "/api/cards/a%2Fb/transactions"], ["%2e%2e", "/api/cards/%252e%252e/transactions"], ["../x", "/api/cards/..%2Fx/transactions"]]) {
      const calls = stubFetch(() => json(200, {}));
      const client = await connect({});
      await client.callTool({ name: "cards_list_card_transactions", arguments: { cardId } });
      assert.equal(calls.at(-1).path, expected, cardId);
    }
  });

  test("issue_card_for_customer refuses a customer_id of ..", async () => {
    const calls = stubFetch(() => json(200, { data: {} }));
    const client = await connect({});
    const result = await client.callTool({ name: "issue_card_for_customer", arguments: { customer_id: "..", employment_status: "employed", occupation: "15-1132", amount_usd: "2" } });
    assert.ok(result.isError);
    assert.ok(!calls.some((c) => c.path.startsWith("/api/cards/kyc/")), "read the KYC status of a different route");
  });
});

describe("--toolsets", () => {
  const run = (...args) => spawnSync(process.execPath, ["dist/index.js", ...args], { encoding: "utf8", env: { PATH: process.env.PATH } });

  test("an unknown toolset exits 2 and names it", () => {
    const r = run("--toolsets", "cards,payout", "--list-toolsets");
    assert.equal(r.status, 2);
    assert.match(r.stderr, /Unknown toolset: payout/);
  });
  test("all can't be combined, and a missing value exits 2", () => {
    assert.equal(run("--toolsets", "all,cards").status, 2);
    assert.equal(run("--toolsets", "--allow-writes").status, 2);
    assert.equal(run("--toolsets").status, 2);
  });
  test("known toolsets and all are accepted", () => {
    assert.equal(run("--toolsets", "cards,payouts", "--list-toolsets").status, 0);
    assert.equal(run("--toolsets=all", "--list-toolsets").status, 0);
  });
});

describe("destructive tools", () => {
  test("every name in the list is a real tool", () => {
    const names = new Set(loadGeneratedTools().map((t) => t.name));
    for (const name of DESTRUCTIVE_TOOLS) assert.ok(names.has(name), `${name} isn't in tools.json`);
  });

  test("money-moving tools are marked destructive, and reads aren't", async () => {
    stubFetch(() => json(200, {}));
    // Without --production, so destructive tools aren't locked.
    const client = await connect({ enterpriseApiKey: "k", production: false });
    const { tools } = await client.listTools();
    const hint = (n) => tools.find((t) => t.name === n)?.annotations.destructiveHint;
    for (const n of ["payouts_finalize", "withdrawals_create", "lightning_pay", "enterprise_post_transactions", "issue_card_for_customer", "cards_terminate"]) {
      assert.equal(hint(n), true, n);
    }
    for (const n of ["payouts_create_quote", "addresses_validate", "balances_list"]) assert.notEqual(hint(n), true, n);
  });
});

describe("idempotency_key in a Business request body", () => {
  test("is filled in, sent, and returned on success and on error", async () => {
    let calls = stubFetch(() => json(200, { data: {} }));
    const client = await connect({});
    const ok = parse(await client.callTool({ name: "transfers_create_internal", arguments: { body: { amount: "1" } } }));
    assert.ok(ok.idempotency_key_used);
    assert.equal(calls.at(-1).body.idempotency_key, ok.idempotency_key_used);

    calls = stubFetch(() => json(502, {}));
    const failed = parse(await client.callTool({ name: "transfers_create_internal", arguments: { body: { amount: "1" } } }));
    assert.equal(calls.at(-1).body.idempotency_key, failed.idempotency_key_used);
    assert.match(failed.outcome, /^unknown/);
  });

  test("a key the caller passes is sent exactly", async () => {
    const calls = stubFetch(() => json(200, { data: {} }));
    const client = await connect({});
    const out = parse(await client.callTool({ name: "exchange_rates_execute_conversion", arguments: { body: { idempotency_key: "k-1" } } }));
    assert.equal(out.idempotency_key_used, "k-1");
    assert.equal(calls.at(-1).body.idempotency_key, "k-1");
  });
});

describe("observability", () => {
  // Collects the JSON lines written to stderr while fn runs.
  async function captureLog(fn, { enabled = true } = {}) {
    const lines = [];
    if (enabled) delete process.env.BITNOB_MCP_LOG;
    const write = process.stderr.write;
    process.stderr.write = (chunk, ...rest) => {
      const s = String(chunk);
      if (s.startsWith('{"ts"')) { lines.push(JSON.parse(s)); return true; }
      return write.call(process.stderr, chunk, ...rest);
    };
    try { await fn(); } finally { process.stderr.write = write; process.env.BITNOB_MCP_LOG = "off"; }
    return lines;
  }
  const pkgVersion = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;

  test("logs one line per API call, with the tool and step, and nothing sensitive", async () => {
    stubFetch(({ method, path }) => {
      if (method === "POST" && path === "/api/customers") return json(200, { data: { id: "cus_9", email: "ada@example.org", first_name: "Ada", last_name: "Obi", phone_number: "8012345678" } });
      if (method === "POST" && path === "/api/cards/kyc") return json(200, { data: { normalized_status: "approved" } });
      if (path.startsWith("/api/cards/kyc/")) return json(200, { data: { normalized_status: "none" } });
      return json(400, { success: false, error: { code: "VALIDATION_ERROR", message: "bad" }, request_id: "req_1", correlation_id: "cor_1" });
    });
    const client = await connect({ webhookSecret: "whsec-sentinel" });
    const customer = { first_name: "Ada", last_name: "Obi", email: "ada@example.org", phone_number: "8012345678", dial_code: "+234", country: "NGA", date_of_birth: "1990-01-01", line1: "1 Road", city: "Lagos", state: "Lagos", id_type: "bvn", id_number: "22200000000" };
    const lines = await captureLog(() => client.callTool({ name: "issue_card_for_customer", arguments: { customer, employment_status: "employed", occupation: "15-1132", amount_usd: "2", reference: "ref-1" } }));
    const calls = lines.filter((l) => l.event === "api_call");
    assert.deepEqual(calls.map((l) => [l.tool, l.step, l.method, l.path]), [
      ["issue_card_for_customer", "sandbox_check", "GET", "/api/whoami"],
      ["issue_card_for_customer", "create_customer", "POST", "/api/customers"],
      ["issue_card_for_customer", "kyc_status", "GET", "/api/cards/kyc/cus_9"],
      ["issue_card_for_customer", "submit_kyc", "POST", "/api/cards/kyc"],
      ["issue_card_for_customer", "create_card", "POST", "/api/cards"],
    ]);
    const last = calls.at(-1);
    assert.equal(last.status, 400);
    assert.equal(last.request_id, "req_1");
    assert.equal(last.code, "VALIDATION_ERROR");
    assert.equal(last.reference, "ref-1");
    assert.equal(typeof last.duration_ms, "number");
    const all = JSON.stringify(lines);
    for (const secret of ["test-secret", "whsec-sentinel", "ada@example.org", "8012345678", "22200000000"]) {
      assert.ok(!all.includes(secret), `the log contains ${secret}`);
    }
  });

  test("logs a call with no response, and leaves out query strings", async () => {
    stubFetch(() => { throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }); });
    const client = await connect({});
    const lines = await captureLog(() => client.callTool({ name: "customers_list", arguments: { email: "ada@example.org" } }));
    const call = lines.find((l) => l.path === "/api/customers");
    assert.equal(call.error, "ECONNRESET");
    assert.equal(call.status, undefined);
    assert.ok(!JSON.stringify(lines).includes("ada@example.org"));
  });

  test("BITNOB_MCP_LOG=off turns the log off", async () => {
    stubFetch(() => json(200, {}));
    const client = await connect({});
    const lines = await captureLog(() => client.callTool({ name: "balances_list", arguments: {} }), { enabled: false });
    assert.equal(lines.length, 0);
  });

  test("sends a User-Agent with the package version, and the server reports that version", async () => {
    const calls = stubFetch(() => json(200, {}));
    const client = await connect({ enterpriseApiKey: "k" });
    await client.callTool({ name: "balances_list", arguments: {} });
    assert.equal(calls.at(-1).headers["User-Agent"], `bitnob-mcp/${pkgVersion}`);
    assert.equal(client.getServerVersion().version, pkgVersion);
  });

  test("errors keep field details, ids, Retry-After and non-JSON bodies", async () => {
    stubFetch(({ path }) => {
      if (path === "/api/payouts/quotes") return json(400, { success: false, error: { code: "VALIDATION_ERROR", message: "Validation failed", details: { country: "Country is required" } }, request_id: "req_2" });
      if (path === "/api/balances") return new Response("<html>502 Bad Gateway</html>", { status: 502 });
      return new Response(JSON.stringify({ code: "RATE_LIMITED", detail: "slow down", correlation_id: "cor_3", request_id: "req_3" }), { status: 429, headers: { "Retry-After": "12" } });
    });
    const client = await connect({});
    const v = parse(await client.callTool({ name: "payouts_create_quote", arguments: { body: {} } }));
    assert.deepEqual(v.details, { country: "Country is required" });
    assert.equal(v.request_id, "req_2");
    const gw = parse(await client.callTool({ name: "balances_list", arguments: {} }));
    assert.match(gw.body_text, /502 Bad Gateway/);
    const rl = parse(await client.callTool({ name: "transactions_list", arguments: {} }));
    assert.equal(rl.retry_after_seconds, "12");
    assert.equal(rl.correlation_id, "cor_3");
  });

  test("multi-step tools say which step failed and what was already done", async () => {
    stubFetch(({ method, path }) => {
      if (path.startsWith("/api/cards/kyc/")) return json(200, { data: { normalized_status: "none" } });
      return json(503, {});
    });
    const client = await connect({});
    const out = parse(await client.callTool({ name: "issue_card_for_customer", arguments: { customer_id: "cus_1", employment_status: "employed", occupation: "15-1132", amount_usd: "2" } }));
    assert.equal(out.failed_step, "submit_kyc");
    assert.equal(out.kyc_submitted, undefined);
    assert.equal(out.customer_id, "cus_1");

    stubFetch(({ path }) => path === "/api/payouts/quotes" ? json(200, { data: { payout: { quote_id: "QT_9" } } }) : json(400, { code: "BAD" }));
    const p = parse(await client.callTool({ name: "payout_quote_and_initialize", arguments: { from_asset: "USDT", to_currency: "KES", country: "KE", amount: "1", beneficiary: {}, payment_reason: "x" } }));
    assert.equal(p.failed_step, "initialize");
    assert.equal(p.quote_id, "QT_9");
  });

  test("a long list is cut without losing the pagination fields after it", async () => {
    const transactions = Array.from({ length: 2000 }, (_, i) => ({ id: `tx_${i}`, memo: "x".repeat(60) }));
    stubFetch(() => json(200, { data: { transactions, next_cursor: "CURSOR_42", has_more: true } }));
    const client = await connect({});
    const result = await client.callTool({ name: "transactions_list", arguments: {} });
    const t = result.content[0].text;
    assert.ok(t.length <= 60_000 + 300, `${t.length} characters`);
    const [json_, note] = t.split("\n… ");
    const body = JSON.parse(json_);
    assert.equal(body.data.next_cursor, "CURSOR_42");
    assert.equal(body.data.has_more, true);
    assert.ok(body.data.transactions.length > 0 && body.data.transactions.length < 2000);
    assert.match(note, new RegExp(`showing ${body.data.transactions.length} of 2000 items in data\\.transactions`));
  });
});

describe("issue_card_for_customer", () => {
  const base = { employment_status: "employed", occupation: "15-1132", amount_usd: "2" };
  const customer = { first_name: "Ada", last_name: "Obi", email: "ada@example.org", phone_number: "8012345678", dial_code: "+234", country: "NGA", date_of_birth: "1990-01-01", line1: "1 Road", city: "Lagos", state: "Lagos", id_type: "bvn", id_number: "22200000000" };
  const card = (status) => json(200, { data: { card: { id: "card_1", status } } });

  test("names the prepaid program on the status check, the KYC and the card", async () => {
    const calls = stubFetch(({ method, path }) => {
      if (method === "GET" && path === "/api/cards/kyc/cus_1") return json(200, { data: { normalized_status: "none" } });
      if (method === "POST" && path === "/api/cards/kyc") return json(200, { data: { normalized_status: "approved" } });
      return card("pending");
    });
    const seen = [];
    const realStub = globalThis.fetch;
    globalThis.fetch = async (url, init) => { seen.push(new URL(url).searchParams.get("card_program")); return realStub(url, init); };
    const client = await connect({});
    const out = parse(await client.callTool({ name: "issue_card_for_customer", arguments: { ...base, customer_id: "cus_1" } }));
    assert.equal(out.card_id, "card_1");
    assert.ok(seen.includes("prepaid"), "the status check didn't name the program");
    assert.equal(calls.find((c) => c.method === "POST" && c.path === "/api/cards/kyc").body.card_program, "prepaid");
    assert.equal(calls.find((c) => c.method === "POST" && c.path === "/api/cards").body.card_program, "prepaid");
  });

  test("doesn't submit KYC again for an approved customer", async () => {
    const calls = stubFetch(({ method, path }) => method === "GET" ? json(200, { data: { normalized_status: "approved" } }) : card("pending"));
    const client = await connect({});
    await client.callTool({ name: "issue_card_for_customer", arguments: { ...base, customer_id: "cus_1" } });
    assert.ok(!calls.some((c) => c.method === "POST" && c.path === "/api/cards/kyc"), "KYC was submitted again");
  });

  test("doesn't submit KYC again while it's pending, and returns verification_link", async () => {
    const calls = stubFetch(() => json(200, { data: { normalized_status: "pending", completion_link: "", verification_link: "https://verify.example/abc", verification_link_expires_at: "2026-12-01T00:00:00Z" } }));
    const client = await connect({});
    const out = parse(await client.callTool({ name: "issue_card_for_customer", arguments: { ...base, customer_id: "cus_1" } }));
    assert.equal(out.kyc_status, "pending");
    assert.equal(out.verification_link, "https://verify.example/abc");
    assert.ok(out.verification_link_expires_at);
    assert.equal(out.kyc_submitted, false);
    assert.ok(!calls.some((c) => c.method === "POST"), "something was submitted");
  });

  test("uses the KYC submission's own status and link", async () => {
    stubFetch(({ method }) => method === "GET"
      ? json(200, { data: { normalized_status: "none" } })
      : json(200, { data: { normalized_status: "initiated", verification_link: "https://verify.example/new" } }));
    const client = await connect({});
    const out = parse(await client.callTool({ name: "issue_card_for_customer", arguments: { ...base, customer_id: "cus_1" } }));
    assert.equal(out.kyc_status, "initiated");
    assert.equal(out.kyc_submitted, true);
    assert.equal(out.verification_link, "https://verify.example/new");
  });

  test("a rejected KYC is an error with the reason, not a wait", async () => {
    stubFetch(() => json(200, { data: { normalized_status: "rejected", reason: "ID number doesn't match the name", rejection_details: [{ field: "id_number" }] } }));
    const client = await connect({});
    const result = await client.callTool({ name: "issue_card_for_customer", arguments: { ...base, customer_id: "cus_1" } });
    assert.ok(result.isError);
    const out = parse(result);
    assert.equal(out.kyc_status, "rejected");
    assert.match(out.reason, /doesn't match/);
    assert.doesNotMatch(out.next_step, /wait/i);
  });

  test("a card that comes back failed is an error", async () => {
    stubFetch(({ method }) => method === "GET" ? json(200, { data: { normalized_status: "approved" } }) : card("failed"));
    const client = await connect({});
    const result = await client.callTool({ name: "issue_card_for_customer", arguments: { ...base, customer_id: "cus_1" } });
    assert.ok(result.isError);
    assert.equal(parse(result).status, "failed");
  });

  test("refuses amounts outside $2 to $2,500 before sending anything", async () => {
    for (const amount_usd of ["1.99", "2500.01"]) {
      const calls = stubFetch(() => json(200, {}));
      const client = await connect({});
      const result = await client.callTool({ name: "issue_card_for_customer", arguments: { ...base, customer_id: "cus_1", amount_usd } });
      assert.ok(result.isError, amount_usd);
      assert.ok(!calls.some((c) => c.path !== "/api/whoami"), `sent a request for ${amount_usd}`);
    }
  });

  test("stops when the API returns a customer whose name or phone differs, and says which", async () => {
    stubFetch(({ path }) => path === "/api/customers"
      ? json(201, { data: { id: "cus_old", email: "ada@example.org", first_name: "Bola", last_name: "Obi", phone_number: "8099999999" } })
      : json(200, { data: { normalized_status: "approved" } }));
    const client = await connect({});
    const result = await client.callTool({ name: "issue_card_for_customer", arguments: { ...base, customer } });
    assert.ok(result.isError);
    const out = parse(result);
    assert.deepEqual(out.details_that_differ, ["first_name", "phone_number"]);
    assert.equal(out.existing_customer.id, "cus_old");
  });

  test("trims the email before sending, and matches it ignoring case and spaces", async () => {
    const calls = stubFetch(({ path }) => path === "/api/customers"
      ? json(201, { data: { id: "cus_2", email: "ada@example.org", first_name: "Ada", last_name: "Obi", phone_number: "8012345678", created_at: new Date().toISOString() } })
      : path.startsWith("/api/cards/kyc/") ? json(200, { data: { normalized_status: "approved" } }) : card("pending"));
    const client = await connect({});
    const out = parse(await client.callTool({ name: "issue_card_for_customer", arguments: { ...base, customer: { ...customer, email: "  ADA@example.org " } } }));
    assert.equal(calls.find((c) => c.path === "/api/customers").body.email, "ADA@example.org");
    assert.equal(out.customer_created, true);
  });

  test("says when an existing customer with the same details was reused", async () => {
    stubFetch(({ path }) => path === "/api/customers"
      ? json(201, { data: { id: "cus_3", email: "ada@example.org", first_name: "Ada", last_name: "Obi", phone_number: "8012345678", created_at: "2025-01-01T00:00:00Z" } })
      : path.startsWith("/api/cards/kyc/") ? json(200, { data: { normalized_status: "approved" } }) : card("pending"));
    const client = await connect({});
    const out = parse(await client.callTool({ name: "issue_card_for_customer", arguments: { ...base, customer } }));
    assert.equal(out.customer_reused, true);
    assert.equal(out.customer_created, undefined);
  });
});

describe("overrides and generated tools", () => {
  const generated = loadGeneratedTools();
  const names = new Set(generated.map((t) => t.name));

  test("every name in rules.ts is a real tool", () => {
    for (const set of [READ_ONLY_POSTS, WRITING_GETS, new Set(REPLACED_TOOLS.keys())]) {
      for (const name of set) assert.ok(names.has(name), `${name} isn't in tools.json`);
    }
  });

  test("tools.json is consistent: hints match the method, and every path placeholder is an input", () => {
    for (const t of generated) {
      assert.equal(t.annotations.readOnlyHint, t.method === "GET", t.name);
      const placeholders = [...t.path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
      assert.deepEqual([...placeholders].sort(), [...t.pathParams].sort(), t.name);
      for (const p of t.pathParams) assert.ok(t.inputSchema.required?.includes(p), `${t.name}: ${p} isn't required`);
    }
  });

  test("read-only POSTs load without --allow-writes and skip the sandbox check", async () => {
    const calls = stubFetch(() => json(200, { data: { valid: true } }));
    const client = await connect({ allowWrites: false });
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "addresses_validate");
    assert.ok(tool, "addresses_validate didn't load");
    assert.equal(tool.annotations.readOnlyHint, true);
    const result = await client.callTool({ name: "addresses_validate", arguments: { body: { address: "x", chain: "tron" } } });
    assert.ok(!result.isError, result.content[0].text);
    assert.ok(!calls.some((c) => c.path === "/api/whoami"), "ran the sandbox check for a read");
  });

  test("a GET that creates something needs --allow-writes", async () => {
    stubFetch(() => json(200, {}));
    const reads = await connect({ business: undefined, enterpriseApiKey: "k", allowWrites: false });
    assert.ok(!(await reads.listTools()).tools.some((t) => t.name === "enterprise_get_kyt_risk_profiles_default"));
    const writes = await connect({ business: undefined, enterpriseApiKey: "k", allowWrites: true });
    const tool = (await writes.listTools()).tools.find((t) => t.name === "enterprise_get_kyt_risk_profiles_default");
    assert.equal(tool.annotations.readOnlyHint, false);
    assert.equal(isWrite({ name: "enterprise_get_kyt_risk_profiles_default", method: "GET" }), true);
  });

  test("generated tools replaced by hand-written ones aren't listed", async () => {
    stubFetch(() => json(200, {}));
    const client = await connect({});
    const listed = new Set((await client.listTools()).tools.map((t) => t.name));
    for (const [generatedName, replacement] of REPLACED_TOOLS) {
      assert.ok(!listed.has(generatedName), `${generatedName} is listed`);
      assert.ok(listed.has(replacement), `${replacement} isn't listed`);
    }
  });
});

describe("cancellation", () => {
  test("a call the client cancels stops its request and says the outcome is unknown", async () => {
    let aborted = false;
    globalThis.fetch = (url, init = {}) => {
      if (new URL(url).pathname === "/api/whoami") return Promise.resolve(json(200, { data: { environment: "sandbox" } }));
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => { aborted = true; reject(init.signal.reason); }));
    };
    const client = await connect({});
    const controller = new AbortController();
    const pending = client.callTool({ name: "payouts_create_quote", arguments: { body: {} } }, undefined, { signal: controller.signal }).catch((e) => e);
    await new Promise((r) => setTimeout(r, 50));
    controller.abort("user cancelled");
    await pending;
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(aborted, "the request kept running after the client cancelled");
  });

  test("a cancelled write's error names the cause and the reference", async () => {
    globalThis.fetch = async (url) => {
      if (new URL(url).pathname === "/api/whoami") return json(200, { data: { environment: "sandbox" } });
      throw new DOMException("aborted", "AbortError");
    };
    const client = await connect({});
    const out = parse(await client.callTool({ name: "payouts_create_quote", arguments: { body: {} } }));
    assert.match(out.error, /cancelled by the client/);
    assert.match(out.reference_used, /^mcp-/);
    assert.match(out.outcome, /^unknown/);
  });
});

describe("hand-written tool responses", () => {
  test("payout_quote_and_initialize returns total_amount, fee_currency and source_fee", async () => {
    stubFetch(({ path }) => path === "/api/payouts/quotes"
      ? json(200, { data: { payout: { quote_id: "QT_1", fees: "0.5", fee_currency: "USD", source_fee: "0.5", total_amount: "100.5" } } })
      : json(200, { data: { payout: { status: "INITIATED" } } }));
    const client = await connect({});
    const out = parse(await client.callTool({ name: "payout_quote_and_initialize", arguments: { from_asset: "USDT", to_currency: "KES", country: "KE", amount: "100", beneficiary: {}, payment_reason: "x" } }));
    assert.equal(out.total_amount, "100.5");
    assert.equal(out.fee_currency, "USD");
    assert.equal(out.source_fee, "0.5");
  });

  test("a response without data is a clear error naming the request", async () => {
    stubFetch(() => json(200, { success: true }));
    const client = await connect({});
    const result = await client.callTool({ name: "payout_quote_and_initialize", arguments: { from_asset: "USDT", to_currency: "KES", country: "KE", amount: "1", beneficiary: {}, payment_reason: "x" } });
    assert.ok(result.isError);
    const out = parse(result);
    assert.match(out.error, /POST \/api\/payouts\/quotes returned no data/);
    assert.doesNotMatch(out.error, /Cannot read properties/);
  });

  test("simulate_deposit sends an idempotency key, not an amount, and returns it", async () => {
    const calls = stubFetch(() => json(200, { data: { transaction: { amount: "10000", currency: "NGN" } } }));
    const client = await connect({});
    const out = parse(await client.callTool({ name: "simulate_deposit", arguments: { kind: "virtual_account", virtual_account_id: "va_1" } }));
    const sent = calls.find((c) => c.path === "/api/virtual-accounts/va_1/simulate-deposit").body;
    assert.deepEqual(Object.keys(sent), ["idempotency_key"]);
    assert.equal(out.idempotency_key_used, sent.idempotency_key);
  });
});

describe("payout source assets", () => {
  const kes = { from_asset: "KES", to_currency: "KES", country: "KE", amount: "30", beneficiary: {}, payment_reason: "x" };

  for (const asset of ["KES", "UGX"]) {
    test(`a ${asset} payout is quoted offchain with from_asset ${asset}`, async () => {
      const calls = stubFetch(({ path }) => path === "/api/payouts/quotes"
        ? json(200, { data: { payout: { quote_id: "QT_1", from_asset: asset, to_currency: asset } } })
        : json(200, { data: { payout: { status: "INITIATED" } } }));
      const client = await connect({});
      const result = await client.callTool({ name: "payout_quote_and_initialize", arguments: { ...kes, from_asset: asset, to_currency: asset, country: asset === "KES" ? "KE" : "UG" } });
      assert.ok(!result.isError, result.content[0].text);
      const body = calls.find((c) => c.method === "POST" && c.path === "/api/payouts/quotes").body;
      assert.equal(body.from_asset, asset);
      assert.equal(body.to_currency, asset);
      assert.equal(body.source, "offchain");
      assert.equal(parse(result).from_asset, asset);
    });
  }

  test("a fiat source with source onchain is refused before any request", async () => {
    for (const asset of ["NGN", "KES", "UGX"]) {
      const calls = stubFetch(() => json(200, { data: { payout: { quote_id: "QT_1" } } }));
      const client = await connect({});
      const result = await client.callTool({ name: "payout_quote_and_initialize", arguments: { ...kes, from_asset: asset, to_currency: asset, source: "onchain", chain: "TRON" } });
      assert.ok(result.isError, asset);
      assert.match(parse(result).error, new RegExp(`${asset} payouts are offchain only`));
      assert.ok(!calls.some((c) => c.method === "POST"), `${asset} sent a request`);
    }
  });

  test("KES and UGX can't pay out in another currency", async () => {
    const calls = stubFetch(() => json(200, { data: { payout: { quote_id: "QT_1" } } }));
    const client = await connect({});
    const result = await client.callTool({ name: "payout_quote_and_initialize", arguments: { ...kes, to_currency: "NGN", country: "NG" } });
    assert.ok(result.isError);
    assert.match(parse(result).error, /only pays out in KES/);
    assert.ok(!calls.some((c) => c.method === "POST"));
    // to_currency is case-insensitive in the API.
    const ok = await client.callTool({ name: "payout_quote_and_initialize", arguments: { ...kes, to_currency: "kes" } });
    assert.doesNotMatch(ok.content[0].text, /only pays out/);
  });
});

describe("production lock: --allow-tools and confirmation", () => {
  // A client that can show confirmation prompts, answering with answer().
  async function connectConfirming(config, answer) {
    const { server } = createServer({ ...baseConfig, ...config });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: "offline-test", version: "0.0.0" }, { capabilities: { elicitation: {} } });
    const prompts = [];
    client.setRequestHandler(ElicitRequestSchema, async (req) => { prompts.push(req.params); return answer(req.params); });
    await client.connect(b);
    return { client, prompts };
  }
  const live = (handler) => {
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = new URL(url);
      calls.push({ method: init.method ?? "GET", path: u.pathname, body: init.body ? JSON.parse(init.body) : undefined });
      if (u.pathname === "/api/whoami") return json(200, { data: { environment: "live" } });
      return handler ? handler(u) : json(200, { data: { payout: { status: "PROCESSING", ...quote } } });
    };
    return calls;
  };
  const quote = { total_amount: "1", from_asset: "USDT", settlement_amount: "129.56", to_currency: "KES", beneficiary: { account_number: "254700000000" } };
  const finalize = { name: "payouts_finalize", arguments: { quoteId: "QT_1" } };
  const sent = (calls) => calls.filter((c) => c.method !== "GET");

  test("with --production, destructive tools are locked unless named in --allow-tools", async () => {
    live();
    const client = await connect({ production: true });
    const names = new Set((await client.listTools()).tools.map((t) => t.name));
    for (const n of ["payouts_finalize", "withdrawals_create", "issue_card_for_customer", "cards_terminate", "beneficiaries_update", "cards_update_contact", "cards_register_encryption_key"]) assert.ok(!names.has(n), `${n} loaded`);
    assert.ok(names.has("payouts_create_quote"), "a non-destructive write was locked too");
    assert.ok(names.has("payout_quote_and_initialize"));
  });

  test("calling a locked tool says how to unlock it, and sends nothing", async () => {
    const calls = live();
    const client = await connect({ production: true });
    const result = await client.callTool(finalize);
    assert.ok(result.isError);
    const out = parse(result);
    assert.match(out.error, /payouts_finalize is locked/);
    assert.match(out.next_step, /--allow-tools payouts_finalize/);
    assert.equal(sent(calls).length, 0);
  });

  test("an allowed tool runs only after the user confirms, and the prompt shows the details", async () => {
    const calls = live();
    const { client, prompts } = await connectConfirming({ production: true, allowTools: ["payouts_finalize"] }, () => ({ action: "accept", content: { confirm: true } }));
    const result = await client.callTool(finalize);
    assert.ok(!result.isError, result.content[0].text);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0].message, /payouts_finalize/);
    assert.match(prompts[0].message, /QT_1/);
    assert.equal(sent(calls).length, 1);
  });

  test("declining, cancelling or unticking sends nothing", async () => {
    for (const answer of [{ action: "decline" }, { action: "cancel" }, { action: "accept", content: { confirm: false } }]) {
      const calls = live();
      const { client } = await connectConfirming({ production: true, allowTools: ["payouts_finalize"] }, () => answer);
      const result = await client.callTool(finalize);
      assert.ok(result.isError, JSON.stringify(answer));
      assert.match(parse(result).error, /didn't confirm/);
      assert.equal(sent(calls).length, 0, JSON.stringify(answer));
    }
  });

  test("arguments too long to show in full are refused before the prompt, and nothing is sent", async () => {
    const calls = live();
    const { client, prompts } = await connectConfirming({ production: true, allowTools: ["payouts_finalize"] }, () => ({ action: "accept", content: { confirm: true } }));
    const result = await client.callTool({ name: "payouts_finalize", arguments: { quoteId: `QT_${"x".repeat(MAX_SUMMARY_CHARS)}` } });
    assert.ok(result.isError);
    assert.match(parse(result).error, /too long to show in full/);
    assert.equal(prompts.length, 0);
    assert.equal(sent(calls).length, 0);
  });

  const yes = () => ({ action: "accept", content: { confirm: true } });
  const withdrawal = { to_address: "T1", amount: "5000000", currency: "USDT", chain: "tron", reference: "r1" };

  test("arguments outside the schema are refused before the prompt, at any depth", async () => {
    for (const args of [{ amount: "1", body: withdrawal }, { body: { ...withdrawal, amount_usd: "1" } }]) {
      const calls = live();
      const { client, prompts } = await connectConfirming({ production: true, allowTools: ["withdrawals_create"] }, yes);
      const result = await client.callTool({ name: "withdrawals_create", arguments: args });
      assert.ok(result.isError);
      assert.match(parse(result).error, /doesn't take these arguments: (amount|body\.amount_usd)\./);
      assert.equal(prompts.length, 0);
      assert.equal(sent(calls).length, 0);
    }
  });

  test("characters that could disguise an address are escaped in the prompt", async () => {
    live();
    const { client, prompts } = await connectConfirming({ production: true, allowTools: ["withdrawals_create"] }, yes);
    await client.callTool({ name: "withdrawals_create", arguments: { body: { ...withdrawal, to_address: "T\u202e1\u200b\u0430" } } });
    assert.ok(prompts[0].message.includes("T\\u202e1\\u200b\\u0430"));
    assert.match(prompts[0].message, /^[\n\x20-\x7e]*$/);
  });

  test("the payouts_finalize prompt shows the quote's amount and recipient", async () => {
    live();
    const { client, prompts } = await connectConfirming({ production: true, allowTools: ["payouts_finalize"] }, yes);
    await client.callTool(finalize);
    for (const value of ["129.56", "KES", "254700000000"]) assert.ok(prompts[0].message.includes(value), value);
  });

  test("payouts_finalize is refused when the quote has no recipient, and when it changes during the prompt", async () => {
    let beneficiary;
    let calls = live(() => json(200, { data: { payout: { ...quote, beneficiary } } }));
    let c = await connectConfirming({ production: true, allowTools: ["payouts_finalize"] }, yes);
    assert.match(parse(await c.client.callTool(finalize)).error, /amount and recipient/);
    assert.equal(c.prompts.length, 0);
    assert.equal(sent(calls).length, 0);

    beneficiary = { account_number: "1" };
    calls = live(() => json(200, { data: { payout: { ...quote, beneficiary } } }));
    c = await connectConfirming({ production: true, allowTools: ["payouts_finalize"] }, () => { beneficiary = { account_number: "2" }; return yes(); });
    assert.match(parse(await c.client.callTool(finalize)).error, /changed while the user was confirming/);
    assert.equal(sent(calls).length, 0);
  });

  test("a client that can't show prompts is refused, and nothing is sent", async () => {
    const calls = live();
    const client = await connect({ production: true, allowTools: ["payouts_finalize"] });
    const result = await client.callTool(finalize);
    assert.ok(result.isError);
    assert.match(parse(result).error, /can't show a confirmation prompt/);
    assert.equal(sent(calls).length, 0);
  });

  test("hand-written destructive tools ask too", async () => {
    const calls = live();
    const { client, prompts } = await connectConfirming({ production: true, allowTools: ["issue_card_for_customer"] }, () => ({ action: "decline" }));
    const result = await client.callTool({ name: "issue_card_for_customer", arguments: { customer_id: "cus_1", employment_status: "employed", occupation: "15-1132", amount_usd: "2" } });
    assert.ok(result.isError);
    assert.equal(prompts.length, 1);
    assert.equal(sent(calls).length, 0);
  });

  test("Enterprise destructive tools always ask, since there's no sandbox", async () => {
    globalThis.fetch = async () => json(200, {});
    const { client, prompts } = await connectConfirming({ business: undefined, enterpriseApiKey: "k", production: true, allowTools: ["enterprise_post_transactions"] }, () => ({ action: "accept", content: { confirm: true } }));
    const result = await client.callTool({ name: "enterprise_post_transactions", arguments: { body: {} } });
    assert.ok(!result.isError, result.content[0].text);
    assert.equal(prompts.length, 1);
  });

  test("sandbox credentials don't ask, even with --production", async () => {
    stubFetch(() => json(200, { data: { payout: {} } }));
    const { client, prompts } = await connectConfirming({ production: true, allowTools: ["payouts_finalize"] }, () => ({ action: "decline" }));
    const result = await client.callTool(finalize);
    assert.ok(!result.isError, result.content[0].text);
    assert.equal(prompts.length, 0);
  });

  test("if the sandbox check fails, it asks rather than assuming sandbox", async () => {
    globalThis.fetch = async (url) => new URL(url).pathname === "/api/whoami" ? json(503, {}) : json(200, { data: { payout: quote } });
    const { client, prompts } = await connectConfirming({ production: true, allowTools: ["payouts_finalize"] }, () => ({ action: "decline" }));
    await client.callTool(finalize);
    assert.equal(prompts.length, 1);
  });

  test("--allow-tools exits 2 on a name that isn't a tool, and parses a list", () => {
    const run = (...args) => spawnSync(process.execPath, ["dist/index.js", ...args, "--list-toolsets"], { encoding: "utf8", env: { PATH: process.env.PATH } });
    const bad = run("--production", "--allow-tools", "payouts_finalise");
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /no tool named payouts_finalise/);
    assert.equal(run("--production", "--allow-tools=payouts_finalize,issue_card_for_customer").status, 0);
    assert.equal(run("--allow-tools", "--production").status, 2);
    const noProd = run("--allow-tools", "payouts_finalize");
    assert.equal(noProd.status, 0);
    assert.match(noProd.stderr, /only applies with --production/);
  });
});

describe("second review pass", () => {
  test("simulate_deposit matches EVM addresses whatever their case", async () => {
    const own = "0x52908400098527886E0F7030069857D2E4169EE7";
    const calls = stubFetch(({ path }) => path === "/api/addresses"
      ? json(200, { data: { addresses: [{ address: own }], has_more: false } })
      : json(200, { data: { transaction_id: "t1", status: "pending" } }));
    const client = await connect({});
    const result = await client.callTool({ name: "simulate_deposit", arguments: { kind: "crypto", address: own.toLowerCase(), chain: "polygon", currency: "USDT", amount: "1000000" } });
    assert.ok(!result.isError, result.content[0].text);
    assert.ok(calls.some((c) => c.path === "/api/withdrawals"));
  });

  test("simulate_deposit keeps other chains' addresses case-sensitive", async () => {
    const calls = stubFetch(() => json(200, { data: { addresses: [{ address: "TXyzAbc123" }], has_more: false } }));
    const client = await connect({});
    const result = await client.callTool({ name: "simulate_deposit", arguments: { kind: "crypto", address: "txyzabc123", chain: "tron", currency: "USDT", amount: "1000000" } });
    assert.ok(result.isError);
    assert.ok(!calls.some((c) => c.path === "/api/withdrawals"));
  });

  test("simulate_deposit says when it stopped looking, rather than that the address isn't yours", async () => {
    stubFetch(() => json(200, { data: { addresses: [{ address: "other" }], has_more: true, next_cursor: "c" } }));
    const client = await connect({});
    const out = parse(await client.callTool({ name: "simulate_deposit", arguments: { kind: "crypto", address: "mine", chain: "tron", currency: "USDT", amount: "1" } }));
    assert.match(out.error, /first 2000 tron addresses/);
  });

  test("a generated tool refuses a body that isn't an object", async () => {
    for (const body of ["text", [1, 2], 5]) {
      const calls = stubFetch(() => json(200, {}));
      const client = await connect({});
      const result = await client.callTool({ name: "payouts_create_quote", arguments: { body } });
      assert.ok(result.isError, JSON.stringify(body));
      assert.match(parse(result).error, /body must be a JSON object/);
      assert.ok(!calls.some((c) => c.method === "POST"));
    }
  });

  test("a read-only POST that times out isn't marked outcome unknown", async () => {
    globalThis.fetch = async () => { throw new DOMException("timed out", "TimeoutError"); };
    const client = await connect({ allowWrites: false });
    const out = parse(await client.callTool({ name: "addresses_validate", arguments: { body: { address: "x", chain: "tron" } } }));
    assert.match(out.error, /timed out/);
    assert.equal(out.outcome, undefined);
  });

  test("copy-skill refuses a path without SKILL.md and keeps the current copy", () => {
    const r = spawnSync(process.execPath, ["scripts/copy-skill.mjs", "/nonexistent/skill"], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /has no SKILL.md/);
    assert.ok(readFileSync(new URL("../../skill/SKILL.md", import.meta.url), "utf8").length > 0);
  });
});

describe("sensitive reads and webhook destinations", () => {
  // whoami answers with env (a string), a status number, or throws.
  const stubEnv = (env) => {
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = new URL(url);
      calls.push({ method: init.method ?? "GET", path: u.pathname });
      if (u.pathname === "/api/whoami") return typeof env === "number" ? json(env, {}) : json(200, { data: { environment: env } });
      return json(200, { data: { customer: { id: "cus_1" } } });
    };
    return calls;
  };
  const read = { name: "customers_get", arguments: { customerId: "cus_1" } };

  test("every open read is a tool the server can load, and isn't a write", () => {
    const known = new Set(knownToolNames());
    const byName = new Map(loadGeneratedTools().map((t) => [t.name, t]));
    for (const n of OPEN_READS) {
      assert.ok(known.has(n), `${n} isn't a tool`);
      if (byName.has(n)) assert.equal(isWrite(byName.get(n)), false, n);
    }
  });

  // Reads the server loads with every toolset, sorted into open and gated.
  async function readsByGate(config) {
    const client = await connect({ ...config, allowWrites: false });
    const names = (await client.listTools()).tools.map((t) => t.name);
    return { client, open: names.filter((n) => OPEN_READS.has(n)), gated: names.filter((n) => !OPEN_READS.has(n)) };
  }

  test("on live credentials without --production, every Business read that isn't open is refused and fetches nothing", async () => {
    const calls = stubEnv("live");
    const { client, gated } = await readsByGate({});
    assert.ok(gated.length > 40, `only ${gated.length} gated reads`);
    for (const name of gated) {
      const result = await client.callTool({ name, arguments: {} });
      assert.ok(result.isError, name);
      assert.match(parse(result).error, /need the --production flag/, name);
    }
    assert.ok(calls.every((c) => c.path === "/api/whoami"), `fetched ${calls.find((c) => c.path !== "/api/whoami")?.path}`);
  });

  test("on live credentials without --production, open Business reads aren't gated", async () => {
    stubEnv("live");
    const { client, open } = await readsByGate({});
    assert.ok(open.length > 15, `only ${open.length} open reads`);
    for (const name of open) {
      const result = await client.callTool({ name, arguments: {} });
      if (result.isError) assert.doesNotMatch(result.content[0].text, /--production/, name);
    }
  });

  test("without --production, every Enterprise read that isn't open is refused without any request", async () => {
    const calls = stubEnv("live");
    const { client, gated, open } = await readsByGate({ business: undefined, enterpriseApiKey: "k" });
    assert.ok(gated.length > 30, `only ${gated.length} gated Enterprise reads`);
    for (const name of gated) {
      const result = await client.callTool({ name, arguments: {} });
      assert.ok(result.isError, name);
      const out = parse(result);
      assert.match(out.error, /Enterprise API has no sandbox/, name);
      assert.match(out.next_step, /restarting the server with --production/, name);
    }
    assert.equal(calls.length, 0, "a refused Enterprise read made a request");
    for (const name of ["enterprise_get_me", "enterprise_get_assets"]) {
      assert.ok(open.includes(name), name);
      const result = await client.callTool({ name, arguments: {} });
      assert.ok(!result.isError, `${name}: ${result.content[0].text}`);
    }
    const tool = (await client.listTools()).tools.find((t) => t.name === "enterprise_get_wallets");
    assert.match(tool.description, /needs the --production flag/);
  });

  test("with --production, Enterprise reads are allowed", async () => {
    const calls = stubEnv("live");
    const client = await connect({ business: undefined, enterpriseApiKey: "k", allowWrites: false, production: true });
    const result = await client.callTool({ name: "enterprise_get_wallets", arguments: {} });
    assert.ok(!result.isError, result.content[0].text);
    assert.ok(calls.some((c) => c.path.endsWith("/wallets")));
  });

  test("reference lists stay open on live credentials", async () => {
    const calls = stubEnv("live");
    const client = await connect({ allowWrites: false });
    const result = await client.callTool({ name: "customers_list_countries", arguments: {} });
    assert.ok(!result.isError, result.content[0].text);
    assert.ok(!calls.some((c) => c.path === "/api/whoami"), "checked the environment for a non-sensitive read");
  });

  test("sandbox credentials, or --production, allow them", async () => {
    stubEnv("sandbox");
    let client = await connect({ allowWrites: false });
    assert.ok(!(await client.callTool(read)).isError);
    const calls = stubEnv("live");
    client = await connect({ allowWrites: false, production: true });
    assert.ok(!(await client.callTool(read)).isError);
    assert.ok(calls.some((c) => c.path === "/api/customers/cus_1"));
  });

  test("if the sandbox check fails, the read is refused rather than allowed", async () => {
    const calls = stubEnv(503);
    const client = await connect({ allowWrites: false });
    const result = await client.callTool(read);
    assert.ok(result.isError);
    assert.match(parse(result).error, /Couldn't check whether these are sandbox credentials/);
    assert.ok(!calls.some((c) => c.path === "/api/customers/cus_1"));
  });

  test("sensitive reads say so in their description", async () => {
    stubEnv("sandbox");
    const client = await connect({ allowWrites: false });
    const tool = (await client.listTools()).tools.find((t) => t.name === "customers_get");
    assert.match(tool.description, /needs the --production flag/);
  });

  test("creating or changing a webhook or subscription is locked in production", async () => {
    globalThis.fetch = async () => json(200, {});
    const client = await connect({ business: undefined, enterpriseApiKey: "k", production: true });
    const names = new Set((await client.listTools()).tools.map((t) => t.name));
    for (const n of ["enterprise_post_webhooks", "enterprise_patch_webhooks_by_id", "enterprise_post_subscriptions", "enterprise_patch_subscriptions_by_id", "enterprise_post_webhooks_by_id_rotate_secret"]) {
      assert.ok(!names.has(n), `${n} loaded`);
    }
    assert.ok(names.has("enterprise_get_webhooks") || [...names].some((n) => n.startsWith("enterprise_get_webhooks")), "webhook reads were locked too");
  });
});
