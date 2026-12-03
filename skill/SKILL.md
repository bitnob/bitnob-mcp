---
name: bitnob
description: Build integrations with Bitnob, the financial infrastructure API for bitcoin, stablecoins and local currency payments across Africa. Use when writing code that signs Bitnob Business API requests, sends payouts, issues and funds virtual cards, trades between BTC, USDT, USDC and NGN, opens virtual accounts, collects KES and UGX by mobile money, sends stablecoins, verifies Bitnob webhooks, or calls the non-custodial Bitnob Enterprise API.
metadata:
  author: bitnob
  version: "1.3.0"
---

# Bitnob

Bitnob has two APIs:

| API | What it does | Base URL | Auth |
|---|---|---|---|
| Business API | Custodial: Bitnob holds balances. Payouts, virtual cards, trading, virtual accounts, stablecoin and bitcoin transfers. | `https://api.bitnob.com` | HMAC-SHA256 request signing |
| Enterprise API | Non-custodial wallets with policy-governed signing. | `https://api.platform.bitnob.com` | `X-API-Key` header |

Money movement is asynchronous. A successful response means the request was accepted. Confirm the outcome from the webhook, and reconcile against the list endpoints on a schedule.

## Rules

Follow these in all Bitnob code. The reference files below have the details.

- **Sign every Business API request.** Send `X-Auth-Client`, `X-Auth-Timestamp`, `X-Auth-Nonce` and `X-Auth-Signature`, the hex HMAC-SHA256 of `CLIENT_ID:TIMESTAMP:NONCE:BODY` keyed with your client secret. Serialize the body once and use that same string for signing and sending. Read [auth](references/auth.md) before writing a signing helper.
- **Use sandbox credentials.** Sandbox and production share the base URL, and the credentials select the environment. `GET /api/whoami` returns `data.environment`. Load credentials from environment variables, never from code.
- **Never parse an amount into a float.** Formats differ by product: smallest-unit integer strings, major-unit decimal strings, and card micro-units. Check [amounts](references/amounts.md) for the product you're calling.
- **Create the `reference` before the first attempt and reuse it on every retry.** Never create a new reference because a request timed out. A `409` on a retry means the action already exists. Crypto-pair trading orders don't check the reference, so look one up before you resend it. See [retries](references/retries.md).
- **Read `expires_at` from every quote.** Don't assume a fixed window. Create a new quote when one expires.
- **Verify webhooks against the raw body** before parsing JSON, and skip `event_id` values you've already handled. See [webhooks](references/webhooks.md).
- **Branch on the error `code`, never on `detail` wording,** and handle both the current and the new error codes. See [errors](references/errors.md).
- **Never fetch, print, log or store full card numbers or CVVs.** Don't call `GET /api/cards/{cardId}/secure` yourself or repeat its response, and don't write code that logs it. To show a card, use `masked_pan`. See [cards](references/cards.md#card-numbers-and-cvvs).

## Reference files

Read the file for the task before writing code.

| Task | File |
|---|---|
| Sign Business API requests, check sandbox vs production, authenticate to the Enterprise API | [references/auth.md](references/auth.md) |
| Amount formats and units for each product | [references/amounts.md](references/amounts.md) |
| References, retries, duplicate handling and quote expiry | [references/retries.md](references/retries.md) |
| Send a payout (quote, initialize, finalize, track) | [references/payouts.md](references/payouts.md) |
| Send or receive stablecoins and bitcoin | [references/stablecoins.md](references/stablecoins.md) |
| Trade between BTC, USDT, USDC and NGN | [references/trading.md](references/trading.md) |
| Create customers, run card KYC, issue, fund, freeze and track virtual cards | [references/cards.md](references/cards.md) |
| Open NGN virtual accounts and receive bank transfers, or collect KES and UGX by mobile money | [references/virtual-accounts.md](references/virtual-accounts.md) |
| Verify and handle webhooks | [references/webhooks.md](references/webhooks.md) |
| Error codes and what to do about each | [references/errors.md](references/errors.md) |
| Call the Enterprise API: keys, idempotency, errors | [references/enterprise.md](references/enterprise.md) |

## Resources

- Page index: https://www.bitnob.dev/llms.txt
- Business API authentication: https://www.bitnob.dev/api-reference/authentication/authentication
- Enterprise API authentication: https://www.bitnob.dev/docs/platform/authentication
- Currencies and amounts: https://www.bitnob.dev/docs/getting-started/core-concepts-and-architecture/currencies-and-amounts
- Idempotency and references: https://www.bitnob.dev/docs/getting-started/api-best-practices/idempotency-and-reference-integrity
- Webhooks: https://www.bitnob.dev/api-reference/webhooks
- Changelog: https://www.bitnob.dev/changelog
