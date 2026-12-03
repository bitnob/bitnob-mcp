import { orNew, ToolError, withContext } from "../errors.js";
import { data, type AddressPage, type SimulatedDeposit, type Withdrawal } from "../responses.js";
import { segment } from "../rules.js";
import type { ToolContext, ToolDef } from "./types.js";

// How far to look through the account's addresses: 20 pages of 100.
const MAX_ADDRESS_PAGES = 20;

export function simulateDepositTool({ config, api }: ToolContext): ToolDef | undefined {
  if (!config.business || !config.allowWrites) return undefined;
  return {
    name: "simulate_deposit",
    description:
      "Sandbox only: makes a test deposit arrive, so you can test deposit handling and webhooks. Refused with production credentials, even with --production. " +
      "kind \"virtual_account\": simulates a bank transfer into an NGN virtual account. Each one credits ₦10,000, and the sandbox allows ₦100,000 an hour. Pass idempotency_key to retry safely; one is generated and returned as idempotency_key_used otherwise. " +
      "kind \"crypto\": the sandbox can't simulate crypto deposits, so this sends from your own sandbox balance to the address (one of your own Bitnob addresses), which then receives a deposit.success webhook. The amount comes back as the deposit, but the send fee (about 1 USDT) doesn't.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["virtual_account", "crypto"] },
        virtual_account_id: { type: "string", description: "For virtual_account." },
        idempotency_key: { type: "string", description: "For virtual_account: reuse the same key when you retry." },
        address: { type: "string", description: "For crypto: the deposit address, from addresses_generate." },
        chain: { type: "string", description: "For crypto, such as polygon." },
        currency: { type: "string", enum: ["USDT", "USDC", "BTC"], description: "For crypto." },
        amount: { type: "string", description: "For crypto: integer string in the smallest unit (USDT and USDC have 6 decimals, BTC 8), such as \"1000000\" for 1 USDT." },
      },
      required: ["kind"],
    },
    annotations: { title: "Simulate a deposit (sandbox)", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    write: true,
    api: "business",
    async run(args) {
      if ((await api.businessEnvironment()) !== "sandbox") {
        throw new ToolError({ error: "simulate_deposit only works with sandbox credentials." });
      }
      if (args.kind === "virtual_account") {
        const path = `/api/virtual-accounts/${segment("virtual_account_id", args.virtual_account_id)}/simulate-deposit`;
        // The amount is fixed at ₦10,000; the API reads only the key.
        const key = orNew(args.idempotency_key);
        const res = await withContext({ idempotency_key_used: key }, () => api.call("business", "POST", path, { body: { idempotency_key: key } }));
        const t = data<SimulatedDeposit>(res, `POST ${path}`).transaction;
        return {
          idempotency_key_used: key,
          credited: { amount: t?.amount, currency: t?.currency, status: t?.status, transaction_id: t?.transaction_id },
          next_step: "A virtual_account.deposit.success webhook follows. The deposit is also listed by virtual_accounts_list_transactions.",
        };
      }
      if (args.kind === "crypto") {
        for (const k of ["address", "chain", "currency", "amount"]) {
          if (!args[k]) throw new ToolError({ error: `${k} is required for a crypto deposit.` });
        }
        if (!/^\d+$/.test(String(args.amount))) throw new ToolError({ error: "amount must be an integer string in the smallest unit, such as \"1000000\" for 1 USDT." });
        // Only send to the account's own addresses, so the money comes back.
        // EVM addresses are hex and case-insensitive (mixed case is only a
        // checksum); other chains' addresses are case-sensitive.
        const same = (a: string | undefined, b: string) =>
          a !== undefined && (/^0x[0-9a-f]{40}$/i.test(b) ? a.toLowerCase() === b.toLowerCase() : a === b);
        let mine = false;
        let more = false;
        let cursor: string | undefined;
        for (let page = 0; page < MAX_ADDRESS_PAGES && !mine; page++) {
          const res = await api.call("business", "GET", "/api/addresses", { step: "check_own_address", query: { chain: args.chain, limit: 100, cursor } });
          const own = data<AddressPage>(res, "GET /api/addresses");
          mine = (own.addresses ?? []).some((a) => same(a.address, String(args.address)));
          cursor = own.next_cursor;
          more = Boolean(own.has_more && cursor);
          if (!more) break;
        }
        if (!mine && more) {
          throw new ToolError({ error: `Couldn't find that address in your first ${MAX_ADDRESS_PAGES * 100} ${args.chain} addresses, so nothing was sent. Create a new one with addresses_generate and use it.` });
        }
        if (!mine) {
          throw new ToolError({ error: "That address isn't one of your Bitnob addresses. Create one with addresses_generate and use it, so the money comes back to you as a deposit." });
        }
        const reference = orNew(undefined, "mcp-sim");
        const res = await withContext({ reference_used: reference }, () => api.call("business", "POST", "/api/withdrawals", { step: "send", body: {
          to_address: args.address, amount: String(args.amount), currency: args.currency, chain: args.chain, reference,
        } }));
        const d = data<Withdrawal>(res, "POST /api/withdrawals");
        return {
          sent: { transaction_id: d.transaction_id, status: d.status, amount: d.amount, currency: d.currency, reference_used: reference },
          next_step: "A deposit.success webhook for the address follows within about a minute, plus transfer.success for the send.",
        };
      }
      throw new ToolError({ error: "kind must be virtual_account or crypto." });
    },
  };
}
