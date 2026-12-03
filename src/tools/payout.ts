import { orNew, ToolError, withContext } from "../errors.js";
import { dataField, type Payout } from "../responses.js";
import { segment } from "../rules.js";
import type { BitnobApi } from "../api.js";
import type { ToolContext, ToolDef } from "./types.js";

// What finalizing a quote will do, for the confirmation prompt. Refuses when
// the amount or the recipient is missing: the user would confirm blind.
export async function payoutQuoteDetails(api: BitnobApi, quoteId: unknown): Promise<Record<string, unknown>> {
  const path = `/api/payouts/quotes/${segment("quoteId", quoteId)}`;
  const p = dataField<Payout>(await api.call("business", "GET", path, { step: "confirm_details" }), `GET ${path}`, "payout");
  const recipient = p.beneficiary && Object.keys(p.beneficiary).length ? p.beneficiary : undefined;
  if (!p.total_amount || !p.settlement_amount || !recipient) {
    throw new ToolError({ error: "Bitnob didn't return this quote's amount and recipient, so the user can't check them. Nothing was sent.", next_step: "Check that the quote was initialized with a beneficiary." });
  }
  return {
    total_amount: p.total_amount, from_asset: p.from_asset, settlement_amount: p.settlement_amount, to_currency: p.to_currency,
    country: p.country, fees: p.fees, fee_currency: p.fee_currency, beneficiary: recipient,
  };
}

export function payoutTool({ config, api }: ToolContext): ToolDef | undefined {
  if (!config.business || !config.allowWrites) return undefined;
  return {
    name: "payout_quote_and_initialize",
    description: "Quotes a payout and initializes it with the beneficiary in one step, then stops so the user can confirm. It doesn't send money. Show the user settlement_amount, the rate, fees and total_amount; when they confirm, call payouts_finalize with the quote_id (balance-funded payouts), or pay the returned address (onchain). Read the beneficiary fields from payouts_get_country_requirements first. amount is in major units of from_asset as a decimal string; send amount or settlement_amount, not both. NGN, KES and UGX pay from your balance only (source offchain), and KES and UGX pay out only in their own currency (to_currency KES or UGX).",
    inputSchema: {
      type: "object",
      properties: {
        from_asset: { type: "string", enum: ["BTC", "USDT", "USDC", "NGN", "KES", "UGX"], description: "Source asset. NGN, KES and UGX are offchain only; KES and UGX need to_currency set to the same currency." },
        to_currency: { type: "string", description: "Settlement currency, such as KES or NGN." },
        country: { type: "string", description: "Two-letter country code, such as KE." },
        source: { type: "string", enum: ["offchain", "onchain"], description: "offchain pays from your balance; onchain returns a deposit address (BTC, USDT and USDC only). Default offchain." },
        chain: { type: "string", description: "Required when source is onchain, such as TRON for USDT." },
        amount: { type: "string", description: "Decimal string in major units of from_asset." },
        settlement_amount: { type: "string", description: "Decimal string in major units of to_currency." },
        beneficiary: { type: "object", description: "Beneficiary fields for the destination." },
        payment_reason: { type: "string" },
        callback_url: { type: "string", description: "Where this payout's webhooks go." },
        reference: { type: "string", description: "Your unique reference. Generated if left out and returned as reference_used, on success and on error; reuse it on retry." },
        quote_id: { type: "string", description: "Retrying after the quote succeeded and initialize failed: pass the quote_id from the error, with the same reference, to skip the quote." },
      },
      required: ["from_asset", "to_currency", "country", "beneficiary", "payment_reason"],
    },
    annotations: { title: "Quote and initialize a payout", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    write: true,
    api: "business",
    async run(args) {
      if (!args.quote_id && !args.amount === !args.settlement_amount) throw new ToolError({ error: "Send exactly one of amount and settlement_amount." });
      if (!args.quote_id) checkSource(args);
      const reference = orNew(args.reference, "mcp");
      const ctx: Record<string, unknown> = { reference_used: reference };
      return withContext(ctx, async () => {
        let q: Payout;
        if (args.quote_id) {
          ctx.failed_step = "get_quote";
          const path = `/api/payouts/quotes/${segment("quote_id", args.quote_id)}`;
          q = dataField<Payout>(await api.call("business", "GET", path, { step: "get_quote" }), `GET ${path}`, "payout");
        } else {
          ctx.failed_step = "quote";
          const quote = await api.call("business", "POST", "/api/payouts/quotes", { step: "quote", body: {
            from_asset: args.from_asset, to_currency: args.to_currency, country: args.country,
            source: args.source ?? "offchain", chain: args.chain,
            amount: args.amount, settlement_amount: args.settlement_amount,
            payment_reason: args.payment_reason, reference,
          } });
          q = dataField<Payout>(quote, "POST /api/payouts/quotes", "payout");
        }
        ctx.quote_id = q.quote_id;
        ctx.next_step = "The quote exists. To retry, call this tool again with this quote_id and the same reference. Don't request a new quote with this reference.";
        ctx.failed_step = "initialize";
        const initPath = `/api/payouts/${segment("quote_id", q.quote_id)}/initialize`;
        const init = await api.call("business", "POST", initPath, { step: "initialize", body: {
          beneficiary: args.beneficiary, reference, payment_reason: args.payment_reason, callback_url: args.callback_url,
        } });
        const p = dataField<Payout>(init, `POST ${initPath}`, "payout");
        return {
          reference_used: reference,
          quote_id: q.quote_id,
          payout_id: q.id,
          status: p.status,
          amount: q.amount,
          from_asset: q.from_asset,
          settlement_amount: q.settlement_amount,
          to_currency: q.to_currency,
          fees: q.fees,
          fee_currency: q.fee_currency,
          source_fee: q.source_fee,
          total_amount: q.total_amount,
          exchange_rate: q.exchange_rate,
          expires_at: q.expires_at,
          deposit_address: p.address,
          deposit_amount: p.deposit_amount,
          next_step: p.address
            ? `Pay ${p.deposit_amount} ${q.from_asset} to the deposit address before expires_at. Don't call finalize.`
            : "Show these numbers to the user. When they confirm, call payouts_finalize with this quote_id before expires_at.",
        };
      });
    },
  };
}

// Rules from the quote request in the API spec: fiat balances can't fund an
// onchain payout, and KES and UGX only pay out in their own currency.
const FIAT_SOURCES = new Set(["NGN", "KES", "UGX"]);
const SAME_CURRENCY_ONLY = new Set(["KES", "UGX"]);

function checkSource(args: Record<string, any>): void {
  const from = String(args.from_asset ?? "").toUpperCase();
  const source = String(args.source ?? "offchain").toLowerCase();
  if (FIAT_SOURCES.has(from) && source === "onchain") {
    throw new ToolError({ error: `${from} payouts are offchain only: they're paid from your ${from} balance. Leave source out or set it to offchain.` });
  }
  const to = String(args.to_currency ?? "").toUpperCase();
  if (SAME_CURRENCY_ONLY.has(from) && to !== from) {
    throw new ToolError({ error: `A ${from} balance only pays out in ${from}. Set to_currency to ${from}.` });
  }
}
