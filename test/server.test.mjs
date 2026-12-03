// Runs the built server over stdio, the way an MCP client does, and calls
// it against the Bitnob sandbox. Needs sandbox credentials in the environment
// (BITNOB_CLIENT_ID, BITNOB_CLIENT_SECRET) and an allowlisted IP.
//
//   npm test
//
// The write test sends a real sandbox payout of 30 KES (about 0.25 USDT).

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const env = {
  PATH: process.env.PATH,
  BITNOB_CLIENT_ID: process.env.BITNOB_CLIENT_ID ?? "",
  BITNOB_CLIENT_SECRET: process.env.BITNOB_CLIENT_SECRET ?? "",
  BITNOB_WEBHOOK_SECRET: "test-webhook-secret",
};

if (!env.BITNOB_CLIENT_ID || !env.BITNOB_CLIENT_SECRET) {
  console.error("Set BITNOB_CLIENT_ID and BITNOB_CLIENT_SECRET to sandbox values in .env (see .env.example), then run npm test again.");
  process.exit(1);
}

async function connect(args = []) {
  const client = new Client({ name: "bitnob-mcp-test", version: "0.0.0" });
  await client.connect(new StdioClientTransport({ command: "node", args: ["dist/index.js", ...args], env, stderr: "inherit" }));
  return client;
}

const parse = (result) => JSON.parse(result.content[0].text);

describe("default settings (read-only)", () => {
  let client;
  before(async () => (client = await connect()));
  after(() => client?.close());

  test("loads the default toolsets and no write tools", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const name of ["whoami", "verify_webhook_signature", "balances_list", "transactions_list", "exchange_rates_get_rate"]) {
      assert.ok(names.includes(name), `${name} missing`);
    }
    assert.ok(!names.includes("exchange_rates_execute_conversion"), "a write tool loaded without --allow-writes");
    assert.ok(!names.includes("payout_quote_and_initialize"), "a write tool loaded without --allow-writes");
    assert.ok(!names.some((n) => n.startsWith("enterprise_")), "Enterprise tools loaded without a key");
    for (const t of tools) assert.ok(t.annotations?.readOnlyHint, `${t.name} isn't read-only`);
  });

  test("whoami reports sandbox credentials and the server's settings", async () => {
    const out = parse(await client.callTool({ name: "whoami", arguments: {} }));
    assert.equal(out.account.environment, "sandbox");
    assert.equal(out.server.writes_enabled, false);
  });

  test("balances_list returns balances", async () => {
    const result = await client.callTool({ name: "balances_list", arguments: {} });
    assert.ok(!result.isError, result.content[0].text.slice(0, 200));
    assert.ok(Array.isArray(parse(result).data.accounts));
  });

  test("API errors come back as tool errors with the code", async () => {
    const result = await client.callTool({ name: "transactions_get", arguments: { id: "00000000-0000-0000-0000-000000000000" } });
    assert.ok(result.isError);
    const out = parse(result);
    assert.ok(out.status >= 400 && out.code, JSON.stringify(out));
  });

  test("verify_webhook_signature checks the raw body", async () => {
    const raw = '{"event":"deposit.success","event_id":"e1"}';
    const signature = createHmac("sha512", "test-webhook-secret").update(raw).digest("hex");
    assert.equal(parse(await client.callTool({ name: "verify_webhook_signature", arguments: { raw_body: raw, signature } })).valid, true);
    assert.equal(parse(await client.callTool({ name: "verify_webhook_signature", arguments: { raw_body: raw.replace("e1", "e2"), signature } })).valid, false);
    const nonAscii = await client.callTool({ name: "verify_webhook_signature", arguments: { raw_body: raw, signature: "é".repeat(128) } });
    assert.ok(!nonAscii.isError, nonAscii.content[0].text);
    assert.equal(parse(nonAscii).valid, false);
  });

  test("serves the skill as resources", async () => {
    const { resources } = await client.listResources();
    const uris = resources.map((r) => r.uri);
    assert.ok(uris.includes("bitnob://skill/SKILL.md"));
    assert.ok(uris.includes("bitnob://skill/references/payouts.md"));
    const { contents } = await client.readResource({ uri: "bitnob://skill/references/amounts.md" });
    assert.match(contents[0].text, /# Amounts/);
  });
});

describe("every read tool with no required inputs", () => {
  let client;
  before(async () => (client = await connect(["--toolsets", "all"])));
  after(() => client?.close());

  test("answers without an error", async () => {
    const { tools } = await client.listTools();
    const candidates = tools.filter((t) => t.annotations?.readOnlyHint && !(t.inputSchema.required ?? []).length && !["verify_webhook_signature"].includes(t.name));
    const failures = [];
    const notEnabled = [];
    for (const t of candidates) {
      const result = await client.callTool({ name: t.name, arguments: {} });
      if (!result.isError) continue;
      // A feature that isn't switched on for this sandbox account (such as
      // SWIFT payouts) is an answer about the account, not a broken tool.
      if (/"code": "FEATURE_NOT_ENABLED"/.test(result.content[0].text)) notEnabled.push(t.name);
      else failures.push(`${t.name}: ${result.content[0].text.replace(/\s+/g, " ").slice(0, 160)}`);
    }
    console.log(`# called ${candidates.length} read tools${notEnabled.length ? `; not enabled on this account: ${notEnabled.join(", ")}` : ""}`);
    assert.deepEqual(failures, []);
  });
});

describe("writes (--allow-writes, sandbox)", () => {
  let client;
  before(async () => (client = await connect(["--allow-writes", "--toolsets", "payouts"])));
  after(() => client?.close());

  test("quote, initialize and finalize a sandbox payout", async () => {
    const quoted = await client.callTool({
      name: "payout_quote_and_initialize",
      arguments: {
        from_asset: "USDT", to_currency: "KES", country: "KE", settlement_amount: "30", payment_reason: "MCP test",
        beneficiary: { destination_type: "mobile_money", network: "mpesa", account_name: "John Doe", account_number: "254712345678", country: "KE" },
      },
    });
    assert.ok(!quoted.isError, quoted.content[0].text.slice(0, 300));
    const q = parse(quoted);
    assert.equal(q.status, "INITIATED");
    assert.equal(Number(q.settlement_amount), 30);
    assert.match(q.reference_used, /^mcp-/);

    const finalized = await client.callTool({ name: "payouts_finalize", arguments: { quoteId: q.quote_id } });
    assert.ok(!finalized.isError, finalized.content[0].text.slice(0, 300));

    let status;
    for (let i = 0; i < 15 && status !== "SUCCESS"; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      status = parse(await client.callTool({ name: "payouts_get", arguments: { id: q.payout_id } })).data.payout.status;
    }
    assert.equal(status, "SUCCESS");
  });

  test("a generated write tool fills in a reference", async () => {
    const result = await client.callTool({
      name: "payouts_create_quote",
      arguments: { body: { from_asset: "USDT", to_currency: "KES", country: "KE", source: "offchain", settlement_amount: "30", payment_reason: "MCP test" } },
    });
    assert.ok(!result.isError, result.content[0].text.slice(0, 300));
    const out = parse(result);
    assert.match(out.reference_used, /^mcp-/);
    assert.equal(out.response.data.payout.reference, out.reference_used);
  });
});

describe("deposit and card workflow tools (--allow-writes, sandbox)", () => {
  let client;
  before(async () => (client = await connect(["--allow-writes", "--toolsets", "customers,virtual-accounts,addresses,cards"])));
  after(() => client?.close());

  const digits = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join("");
  const newCustomer = () => ({
    first_name: "Test", last_name: "Cardholder", email: `mcp.test+${digits(8)}@bitnob.com`,
    phone_number: `80${digits(8)}`, dial_code: "+234", country: "NGA", date_of_birth: "1990-04-12",
    line1: "4 Creek Road", city: "Apapa", state: "Lagos", id_type: "bvn", id_number: `222${digits(8)}`,
  });

  test("simulate_deposit credits a virtual account", async () => {
    const customer = parse(await client.callTool({ name: "customers_create", arguments: { body: { customer_type: "individual", ...newCustomer() } } })).data;
    const va = parse(await client.callTool({ name: "virtual_accounts_create", arguments: { body: { customer_id: customer.id, currency: "NGN" } } }));
    const accountId = va.response.data.virtual_account.id;
    const result = await client.callTool({ name: "simulate_deposit", arguments: { kind: "virtual_account", virtual_account_id: accountId } });
    assert.ok(!result.isError, result.content[0].text.slice(0, 300));
    const out = parse(result);
    assert.equal(out.credited.amount, "1000000");
    assert.equal(out.credited.status, "completed");
  });

  test("simulate_deposit refuses an address that isn't the account's own", async () => {
    const result = await client.callTool({
      name: "simulate_deposit",
      arguments: { kind: "crypto", address: "0x000000000000000000000000000000000000dEaD", chain: "polygon", currency: "USDT", amount: "1000000" },
    });
    assert.ok(result.isError);
    assert.match(result.content[0].text, /isn't one of your Bitnob addresses/);
  });

  test("simulate_deposit sends a crypto deposit to an own address (costs about 1 USDT)", { skip: !process.env.BITNOB_RUN_COSTLY && "set BITNOB_RUN_COSTLY=1" }, async () => {
    const generated = parse(await client.callTool({ name: "addresses_generate", arguments: { body: { chain: "polygon", label: "mcp test" } } }));
    const address = generated.response.data.address;
    const result = await client.callTool({ name: "simulate_deposit", arguments: { kind: "crypto", address, chain: "polygon", currency: "USDT", amount: "1000000" } });
    assert.ok(!result.isError, result.content[0].text.slice(0, 300));
    assert.equal(parse(result).sent.status, "pending");
  });

  test("issue_card_for_customer stops when the phone number belongs to someone else", async () => {
    const first = newCustomer();
    await client.callTool({ name: "customers_create", arguments: { body: { customer_type: "individual", ...first } } });
    const result = await client.callTool({
      name: "issue_card_for_customer",
      arguments: { customer: { ...newCustomer(), phone_number: first.phone_number }, employment_status: "employed", occupation: "15-1132", amount_usd: "2" },
    });
    assert.ok(result.isError, "a card was issued to the wrong customer");
    assert.match(result.content[0].text, /already belongs to another customer/);
  });

  test("issue_card_for_customer creates a card and returns without waiting (costs $4 of USDC)", { skip: !process.env.BITNOB_RUN_COSTLY && "set BITNOB_RUN_COSTLY=1" }, async () => {
    const result = await client.callTool({
      name: "issue_card_for_customer",
      arguments: { customer: newCustomer(), employment_status: "employed", occupation: "15-1132", amount_usd: "2" },
    });
    assert.ok(!result.isError, result.content[0].text.slice(0, 300));
    const out = parse(result);
    assert.ok(["pending", "active"].includes(out.status), `status ${out.status}`);
    assert.match(out.reference_used, /^mcp-/);
    assert.ok(out.card_id);
  });
});
