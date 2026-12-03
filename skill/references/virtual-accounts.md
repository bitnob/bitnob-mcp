# Virtual accounts

Give each customer their own NGN bank account number. Money they transfer in lands in your NGN balance. Virtual accounts are NGN only: to collect KES or UGX by mobile money, use [collections](#mobile-money-collections-kes-and-ugx). Virtual account amounts are integer strings in kobo: `"1000000"` is ₦10,000. See [amounts](amounts.md). `bitnob()` below is the signing helper from [auth](auth.md), changed to throw on a non-2xx response.

## Open an account and receive a deposit

<!-- snippet: tests/snippets/virtual-account.mjs -->
```javascript
// 1. Open the account. Reusing a reference returns the same account; a new
//    reference for the same customer opens a second one.
const { data: { virtual_account: account } } = await bitnob("POST", "/api/virtual-accounts", {
  customer_id: customer.id,
  currency: "NGN",
  reference: `va-${crypto.randomUUID()}`, // one per account, stored before the call
});
// Show account.account_number, account.bank_name and account.account_name
// to your customer.

// 2. Sandbox only: simulate a bank transfer in. Each simulated deposit
//    credits ₦10,000 ("1000000" kobo), and the sandbox allows ₦100,000 of
//    them an hour. It takes no body.
await bitnob("POST", `/api/virtual-accounts/${account.id}/simulate-deposit`);

// 3. Credit your customer from the virtual_account.deposit.success webhook,
//    and reconcile against the account's transactions.
const { data: { transactions } } = await bitnob("GET", `/api/virtual-accounts/${account.id}/transactions`);
```

`customer_id` is required, and the customer needs `id_type` and `id_number`. Create one as shown in [cards](cards.md). `currency` takes `NGN` only; anything else fails with `400` "Currency must be one of: NGN".

The create response is `data.virtual_account`, with `id`, `account_number`, `account_name`, `bank_name`, `status: "active"`, `lifetime: "permanent"` and `rail: "bank"`.

Past the hourly cap, simulated deposits fail with `429` `RATE_LIMIT_EXCEEDED`, and the `detail` says when the cap resets.

The simulated deposit returns `data.transaction` (with `type: "credit"` and `status: "completed"`) and `data.new_balance`, your NGN balance after the credit. `GET /api/virtual-accounts/{id}/transactions` returns `transactions`, `total`, `limit` and `offset`.

## The deposit webhook

```json
{
  "event": "virtual_account.deposit.success",
  "event_id": "404e7556-0f7e-458f-96b4-57559b2419b7",
  "data": {
    "virtual_account_id": "01a1e3dd-f47e-7fa1-bcb7-b541ed3e51e8",
    "amount": "1000000",
    "currency": "NGN",
    "reference": "sbx-dep-01a1e3de-506b-71db-acac-beff019955b6",
    "transaction_id": "0db8168f-f96e-412a-b6bd-de397e225352",
    "ledger_transaction_id": "0db8168f-f96e-412a-b6bd-de397e225352"
  }
}
```

Match the deposit to your customer by `data.virtual_account_id`. `data.reference` is the deposit's own reference, not the one you gave the account. Use `data.transaction_id` to skip deposits you've already credited. Verify the webhook as shown in [webhooks](webhooks.md).

## Mobile money collections (KES and UGX)

A collection asks one payer for one payment by mobile money: M-Pesa in Kenya, MTN or Airtel in Uganda. The payer approves a prompt on their phone, and the amount is credited to your KES or UGX balance. Collections have their own endpoints under `/api/collections`. `POST /api/virtual-accounts` with `rail: "mobile_money"` or `lifetime: "temporary"` fails with `400` and points there.

```javascript
// amount is a JSON integer in base units (100 = 1 KES), not a string.
// reference is your idempotency key: store it before the call.
const { data: { collection } } = await bitnob("POST", "/api/collections", {
  reference: `col-${crypto.randomUUID()}`,
  currency: "KES",
  amount: 150000, // KES 1,500
  network: "MPESA",
  phone_number: "254712345678",
  payer_name: "John Doe", // optional
});
// collection.status is "active" while it waits for the payer. Store
// collection.id: it's data.virtual_account_id on the collection's webhooks.
```

- **Networks and limits.** `GET /api/collections/supported-currencies` returns each currency's `networks`, `phone_pattern`, `phone_example`, and `min_amount` and `max_amount` in base units. Validate input against it.
- **Phone numbers.** Send the payer's number with or without the country code. It's stored as digits with the country code.
- **Statuses.** `active` while it waits. `closed` when it's finished: paid if `settled_at` is set, unpaid if `failure_reason` is set. `failed` if the prompt couldn't be sent. An unpaid collection closes on its own at `expires_at`, about an hour after it's created. There's no cancel.
- **Retries.** Resending the same `reference` while the collection is `active` returns the same collection, and the payer isn't prompted again. Once it's closed, the reference returns `409` `DUPLICATE_REFERENCE`, so use a new one to ask again.
- **Webhooks.** `virtual_account.deposit.success` when it's paid, and `virtual_account.collection.failed` when it ends unpaid. Credit the payment from the webhook, or from `GET /api/collections/{id}`.
- **Sandbox.** No prompt reaches a phone. `POST /api/collections/{id}/simulate` with `{"outcome": "success"}` (or no body) credits the amount, and `{"outcome": "failed"}` closes it unpaid. Each collection can be simulated once, while it's `active`.
- **Access.** Collections are enabled per company and per currency. Until then, a create returns `403` `FEATURE_NOT_ENABLED`.

Track collections with `GET /api/collections` (filter by `status` or `currency`; page with `first` and `after`), `GET /api/collections/{id}` and `GET /api/collections/{id}/transactions`.
