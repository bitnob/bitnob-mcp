# Payouts

A payout sends local currency to a bank account or mobile money wallet. You pay for it in `BTC`, `USDT`, `USDC` or `NGN`, either from your Bitnob balance (`source: "offchain"`) or with a crypto deposit for each payout (`source: "onchain"`).

Companies can also pay out from a `KES` or `UGX` balance once Bitnob enables it for them. Until then, a quote with `from_asset` `KES` or `UGX` fails with `403` `FEATURE_NOT_ENABLED`. See [Create quote](https://www.bitnob.dev/api-reference/payouts/create-quote) for the rules. Payout responses and webhooks can carry these in `from_asset`, so don't check it against a fixed list.

Payout `amount`, `settlement_amount` and `fees` are decimal strings in major units. `cent_amount` is an integer string in minor units of the settlement currency. See [amounts](amounts.md).

## Before you quote

- `GET /api/payouts/supported-countries` lists each country's `corridors`: the `currency` and the `destination_types` (such as `bank`, `mobile_money` or `swift`) you can pay to.
- `GET /api/payouts/supported-countries/{country}` lists, for each destination type, the beneficiary `fields` (`key`, `required`, a validation `pattern`, and `options` such as mobile networks) and `limits` (`min_amount`, `max_amount`, `currency`). Build the `beneficiary` object from this response, and check the amount against the limits before you quote. Don't hardcode either: they differ by country and destination type.

## Send a payout from your balance

This example pays 0.2 USDT from the balance to a Kenyan M-Pesa number. `bitnob()` is the signing helper from [auth](auth.md), changed to throw on a non-2xx response.

<!-- snippet: tests/snippets/payout-flow.mjs -->
```javascript
// Create the reference once and store it before the first attempt. Send the
// same one on every retry.
const reference = `payout-${crypto.randomUUID()}`;

// 1. Quote. amount is a decimal string in major units of from_asset.
const quote = await bitnob("POST", "/api/payouts/quotes", {
  from_asset: "USDT",
  to_currency: "KES",
  country: "KE",
  source: "offchain",
  amount: "0.2",
  reference,
  payment_reason: "Invoice payment",
});
const { quote_id, settlement_amount, expires_at } = quote.data.payout;
// Show settlement_amount (what the beneficiary gets, in KES) to your user
// before you continue.

// 2. Initialize with the beneficiary, before expires_at. The fields come from
//    GET /api/payouts/supported-countries/KE.
await bitnob("POST", `/api/payouts/${quote_id}/initialize`, {
  beneficiary: {
    destination_type: "mobile_money",
    network: "mpesa",
    account_name: "John Doe",
    account_number: "254712345678",
    country: "KE",
  },
  reference,
  payment_reason: "Invoice payment",
  callback_url: process.env.PAYOUT_CALLBACK_URL,
});

// 3. Finalize (offchain only). No body. This debits your balance.
const finalized = await bitnob("POST", `/api/payouts/${quote_id}/finalize`);
let payout = finalized.data.payout;

// 4. Track it. Webhooks are the main signal. Polling is the fallback; in
//    production, poll from a scheduled job rather than a loop.
const giveUpAt = Date.now() + 10 * 60_000;
while (!["SUCCESS", "FAILED", "EXPIRED"].includes(payout.status)) {
  if (Date.now() > giveUpAt) {
    // Not final yet. Keep the reference and check again from your scheduled job.
    throw new Error(`payout ${payout.id} is still ${payout.status}`);
  }
  await new Promise((resolve) => setTimeout(resolve, 2000));
  payout = (await bitnob("GET", `/api/payouts/${payout.id}`)).data.payout;
}
```

Send either `amount` (major units of `from_asset`) or `settlement_amount` (major units of `to_currency`) in the quote. Send only one: if both are sent, `amount` is used and `settlement_amount` is ignored. `callback_url` on initialize is where this payout's webhooks go.

The response to a quote for 1 USDT, shortened. Every payout response has the same `data.payout` shape, and the fields fill in as the payout moves on.

```json
{
  "success": true,
  "message": "Quote created successfully",
  "data": {
    "payout": {
      "id": "01a1e335-cba8-7c73-abb9-ab12a445f2ef",
      "quote_id": "QT2_21054062",
      "status": "QUOTE",
      "source": "OFFCHAIN",
      "from_asset": "USDT",
      "to_currency": "KES",
      "amount": "1",
      "settlement_amount": "129.56",
      "cent_amount": "12956",
      "fees": "0",
      "fee_currency": "USD",
      "total_amount": "1",
      "exchange_rate": {
        "rate": "129.8246",
        "effective_rate": "129.56",
        "currency": "kes"
      },
      "reference": "payout-4f0c2a9e-0d55-4c43-9f4e-2a0d9c1b7e31",
      "country": "KE",
      "expires_at": "2026-11-16T07:31:16.013001921Z"
    }
  }
}
```

`status` moves through `QUOTE` (quoted), `INITIATED` (initialized), `PENDING` (finalized), `PROCESSING` and then `SUCCESS`. `SUCCESS` is the only success state. `FAILED` and `EXPIRED` are the other final states.

## Fund a payout onchain instead

With `source: "onchain"`, the quote also needs a `chain`, such as `tron`. Without one, the quote fails with `400` `VALIDATION_ERROR`. Don't call finalize. Pay the `address` from the initialize response the `deposit_amount` before `expires_at`, and the payout continues once the deposit arrives. The status is `PENDING_ADDRESS_DEPOSIT` until then.

## Track the payout

Payout webhooks go to the `callback_url` you set on initialize. Verify each one as shown in [webhooks](webhooks.md).

| Event | Final | Status |
|---|---|---|
| `payouts.initialized` | No | `INITIATED` |
| `payouts.processing` | No | `PROCESSING` |
| `payouts.withdrawal.success` | Yes | `SUCCESS` |
| `payouts.withdrawal.failed` | Yes | `FAILED` |
| `payouts.withdrawal.expired` | Yes | `EXPIRED` |

A webhook body looks like this, shortened:

```json
{
  "event": "payouts.processing",
  "event_id": "bcb1fae5-f4f0-4d66-953b-a6a6e51f8e4c",
  "data": {
    "id": "01a1e335-cba8-7c73-abb9-ab12a445f2ef",
    "quote_id": "QT2_21054062",
    "reference": "payout-4f0c2a9e-0d55-4c43-9f4e-2a0d9c1b7e31",
    "status": "processing",
    "amount": "1",
    "settlement_amount": "129.56",
    "from_asset": "usdt",
    "to_currency": "kes",
    "beneficiary": {
      "account_name": "John Doe",
      "account_number": "****5678",
      "country": "KE"
    }
  }
}
```

In webhooks, `data.status`, `from_asset` and `to_currency` are lowercase, and the beneficiary's account number is masked. Match a webhook to your payout by `data.id` or `data.reference`.

The events can arrive out of order: `payouts.withdrawal.success` can come before `payouts.processing`. Decide from `event`, not `data.status`, and never move a payout back from a final status:

<!-- snippet: tests/snippets/payout-events.mjs -->
```javascript
// Payout webhooks can arrive out of order: payouts.withdrawal.success can come
// before payouts.processing. Decide from `event`, and never move a payout back
// from a final status.
const statusForEvent = {
  "payouts.initialized": "INITIATED",
  "payouts.processing": "PROCESSING",
  "payouts.withdrawal.success": "SUCCESS",
  "payouts.withdrawal.failed": "FAILED",
  "payouts.withdrawal.expired": "EXPIRED",
};
const finalStatuses = ["SUCCESS", "FAILED", "EXPIRED"];

function applyPayoutEvent(currentStatus, event) {
  const next = statusForEvent[event.event];
  if (!next) return currentStatus; // not a payout event
  if (finalStatuses.includes(currentStatus)) return currentStatus;
  return next;
}
```

Webhooks can be missed, so also poll. `GET /api/payouts/{id}` returns one payout. `GET /api/payouts` returns `items`, `total_count`, `limit`, `offset` and `has_more`. Use it on a schedule to find payouts whose final webhook never arrived.

## When something goes wrong

| What happened | Response | What to do |
|---|---|---|
| The amount is outside the destination's `limits` | `400` `VALIDATION_ERROR`, with a `detail` such as "Amount 6.49 KES is below minimum of 20.00 KES" | Check `limits` from the country requirements before you quote. |
| The quote's `reference` was used before | `409` `ALREADY_EXISTS` | The payout already exists. Look it up with `GET /api/payouts` instead of quoting again. |
| The quote was already initialized | `400` `VALIDATION_ERROR`, `extensions.reason` is `already_initialized` | Each quote can be initialized once. Create a new quote for a new payout. |
| Your balance can't cover the payout | `422` `INSUFFICIENT_FUNDS` on finalize. The quote and initialize succeed without checking the balance. | Add funds, then finalize again. |
| The quote expired | `400` `VALIDATION_ERROR`, `extensions.reason` is `expired` | Create a new quote. Read `expires_at` from each quote instead of assuming a window. |
