# Virtual cards

Issue USD virtual Visa cards to your customers, fund them, and track their activity. Card money comes from your USDC balance. Leave `card_brand` out when you create a card: it defaults to `visa`, and Bitnob cards are Visa.

Card amounts are micro-units (1 USD = 1,000,000). They're JSON integers in requests and webhooks, and integer strings in responses: send `2000000`, not `"2000000"`. A string amount fails with `400` and `{"error": {"code": "BAD_REQUEST", "message": "Invalid request body"}}`. See [amounts](amounts.md). `bitnob()` below is the signing helper from [auth](auth.md), changed to throw on a non-2xx response.

## Issue a card

<!-- snippet: tests/snippets/card-flow.mjs -->
```javascript
// 1. Create the cardholder. A phone number that's already on file returns
//    that existing customer instead of a new one, still with 201.
const { data: customer } = await bitnob("POST", "/api/customers", {
  customer_type: "individual",
  first_name: person.first_name,
  last_name: person.last_name,
  email: person.email, // a real mailbox: placeholder domains are rejected
  phone_number: person.phone_number,
  dial_code: "+234",
  country: "NGA",
  date_of_birth: person.date_of_birth,
  line1: "4 Creek Road",
  city: "Apapa",
  state: "Lagos",
  id_type: "bvn",
  id_number: person.id_number,
});

// 2. Card KYC. occupation is a code from GET /api/cards/kyc/occupations.
await bitnob("POST", "/api/cards/kyc", {
  customer_id: customer.id,
  card_program: "prepaid",
  employment_status: "employed",
  occupation: "15-1132",
  terms_of_service_accepted: true,
});
const { data: kyc } = await bitnob("GET", `/api/cards/kyc/${customer.id}`);
if (kyc.status !== "approved") {
  // Send the customer to kyc.completion_link, then wait for the
  // virtualcard.user.kyc.complete webhook before creating the card.
  throw new Error(`card KYC is ${kyc.status}`);
}

// 3. Create the card. amount is a JSON integer in micro-units: 2000000 is $2.
//    It's paid from your USDC balance, plus a card creation fee.
const { data: created } = await bitnob("POST", "/api/cards", {
  card_type: "virtual",
  customer_id: customer.id,
  amount: 2000000,
  reference: `card-${crypto.randomUUID()}`,
  webhook_url: process.env.CARD_WEBHOOK_URL,
});
let card = created.card; // status "pending" until virtualcard.created.completed

// 4. Wait for the card to become active. Prefer the webhook; this polls.
const giveUpAt = Date.now() + 5 * 60_000;
while (card.status === "pending" && Date.now() < giveUpAt) {
  await sleep(3000);
  card = (await bitnob("GET", `/api/cards/${card.id}`)).data.card;
}
if (card.status !== "active") throw new Error(`card ${card.id} is ${card.status}`);

// 5. Freeze and unfreeze. After a change, the next one is refused for about
//    30 seconds; the error detail says how long to wait.
await bitnob("POST", `/api/cards/${card.id}/status`, { status: "frozen" });
await sleep(31000);
await bitnob("POST", `/api/cards/${card.id}/status`, { status: "active" });
```

Notes on each step:

- **Customer.** `POST /api/customers` returns `201` for a new customer, and also when the phone number already belongs to one of your customers. In that case it returns the existing customer, even if the name and email you sent are different. Check that the returned customer is the person you meant. Emails on placeholder domains (`example.*`, `.test`, `.invalid`, `.localhost`) fail with `400` `VALIDATION_ERROR`.
- **KYC.** Card KYC needs `id_type` and `id_number` on the customer, or it fails with `400` "id_type and id_number are required". `GET /api/cards/kyc/{customerId}` returns `status`: create cards only when it's `approved`. In sandbox, card KYC is approved straight away, and `POST /api/cards/kyc/{customerId}/simulate-webhook` with `event_type` `kyc-approved`, `kyc-rejected` or `kyc-pending` sends the matching webhook.
- **Create.** The response is `data.card`, with `status: "pending"` and `balance_amount: "0"`. Creating a card with `amount: 2000000` takes $4 from your USDC balance: the $2 card balance, a $1 creation fee and a $1 funding fee. Without enough USDC, it fails with `400` `VALIDATION_ERROR` and `extensions.error_code: "COMPANY_INSUFFICIENT_BALANCE"`, with `required` and `available` amounts.
- **One card at a time.** A second card for the same customer within 30 seconds fails with `429` `RATE_LIMIT_EXCEEDED`. No card is created and no fee is charged. `extensions.existing_card_id` is the card just created, and `extensions.retry_after_seconds` says when you can create another. If you got this after a timed-out create, the card you were waiting for is `existing_card_id`: don't create another.
- **Status.** `available_actions` on a card lists what you can do next, such as `UNFREEZE`, `UPDATE_LIMITS` and `TERMINATE`.

## Fund and withdraw

`POST /api/cards/{cardId}/balance` with `type` (`fund` or `withdraw`), `amount` (JSON integer, micro-units) and a `reference`.

- **Fund.** The minimum is $2 (`2000000`). Each funding charges a $1 fee from your USDC balance on top of the amount. Confirm with the `virtualcard.topup.completed` webhook. A card can't be topped up again for about 2 minutes after its last top-up, and the funding at card creation counts. Too soon, the request fails with `400` `VALIDATION_ERROR` and a `detail` that says how many seconds to wait, such as "You can top up this card again in 120 seconds." Wait that long, then retry with the same `reference`.
- **Withdraw.** The money goes back to your USDC balance. A card must keep at least $1: a withdrawal that would leave less fails with `400` "withdrawal would leave balance below $1.00 minimum". The response is `200` with `message: "Withdrawal processing"` and `success: false` while it's processing; confirm with the `virtualcard.withdrawal.completed` webhook or the card's balance.

## Card numbers and CVVs

`GET /api/cards/{cardId}/secure` returns the full card number, CVV and expiry. Card data like this must not end up anywhere it can be read later:

- Never call it yourself while helping a developer, and never repeat a card number or CVV in a conversation, even one the user pastes.
- In code, never log the response, put it in an error message or store it. CVVs must never be stored.
- To show which card is which, use `masked_pan` from the card object.
- When an app must show the full details to the cardholder, register an RSA public key with `POST /api/cards/encryption-key`. The route then returns the details in `encrypted_details`, and only your system with the private key can read them. See [Decrypt card details](https://www.bitnob.dev/docs/card-issuing/decrypt-card-details).

## Terminate

`DELETE /api/cards/{cardId}` with a body: `{"reason": "…"}`. Sign the body like any other request. Without a body it fails with `400` `BAD_REQUEST`. A card can't be terminated in the first 24 hours after it's created. Terminating returns the card's balance to your USDC balance, confirmed by the `virtualcard.terminated.refund` webhook.

## Transactions and webhooks

`GET /api/cards/{cardId}/transactions` returns `transactions` and `page_info`. Each transaction has a `type` (such as `funding`, `fee` and `withdrawal`), `amount`, `fee_amount`, `balance_before`, `balance_after` and `status`.

Card webhooks go to the `webhook_url` you set on the card. Their `data` fields are camelCase (`cardId`, `balanceAmount`, `companyId`), and amounts are JSON integers in micro-units. Verify them as shown in [webhooks](webhooks.md).

| Event | When |
|---|---|
| `virtualcard.user.kyc.complete` | Card KYC finished. `data.kycPassed` is `true` or `false`, with a `reason`. |
| `virtualcard.created.completed` | The card is active. `data.balanceAmount` is its balance. |
| `virtualcard.withdrawal.completed` | A withdrawal from the card completed. |
| `virtualcard.topup.completed` | A top-up to the card completed. `data.amount` is the amount added. |
| `virtualcard.terminated.refund` | The card was terminated and its balance returned to your USDC balance. `data.amount` is the amount returned. |
| `virtualcard.transaction.authorization` | A purchase was authorized. |
| `virtualcard.transaction.settlement` | A purchase settled. |
| `virtualcard.transaction.declined` | A purchase was declined. `data.reason` says why. |
| `virtualcard.transaction.reversed` | A purchase was reversed. |

In sandbox, `POST /api/cards/{cardId}/simulate-webhook` with `event_type` `authorization`, `settlement`, `decline` or `reversal` sends one of the transaction events to the card's `webhook_url`. Simulated events have `data.simulated: true`.
