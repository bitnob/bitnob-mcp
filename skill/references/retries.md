# References, retries and quotes

## References and retries

Generate a unique `reference` for each money movement before the first attempt, store it, and send the same one on every retry. Never create a new reference because a request timed out.

| Endpoint | A reused reference |
|---|---|
| `POST /api/payouts/quotes` | `409` `ALREADY_EXISTS`. Nothing is created. |
| `POST /api/withdrawals` | `409` `DUPLICATE_KEY_ERROR`. Nothing is sent. |
| `POST /api/addresses` | `409` `DUPLICATE_KEY_ERROR`. No second address is created. |
| `POST /api/cards` | `409` `ALREADY_EXISTS`. No second card is created. |
| `POST /api/virtual-accounts` | Returns the existing account. A new reference for the same customer opens a second account. |
| `POST /api/trading/orders`, NGN pairs | Returns the original order with the same `id`. |
| `POST /api/trading/orders`, crypto pairs | Not checked. A second order executes. Look the order up with `GET /api/trading/orders/{reference}` before you resend. |

When you get a `409` on a retry, the action already exists. Look it up and carry on.

## Quotes

Payouts and trades run against a quote. Every quote has an `expires_at`. Read it from the response, and don't assume a fixed window, because it differs by product and pair.

- An expired payout quote returns `400` `VALIDATION_ERROR` with `extensions.reason: "expired"`. An expired trading quote returns `422` `PRECONDITION_FAILED`. Create a new quote.
- A payout quote can be initialized once. A second initialize returns `400` `VALIDATION_ERROR` with `extensions.reason: "already_initialized"`.
- A trading quote is consumed by the order that fills it. Reusing it returns `422` `PRECONDITION_FAILED`.
