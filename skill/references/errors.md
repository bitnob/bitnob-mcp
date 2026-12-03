# Errors

## Business API error bodies

Most errors look like this:

```json
{
  "type": "https://api.bitnob.com/errors/VALIDATION_ERROR",
  "title": "Validation Error",
  "status": 400,
  "code": "VALIDATION_ERROR",
  "detail": "Quote 'QT2_21054062' has already been initialized",
  "extensions": { "quote_id": "QT2_21054062", "reason": "already_initialized" },
  "request_id": "req_01a1e335-cfaf-7e5b-9edb-85be8ad3f954",
  "correlation_id": "req_01a1e335-cfaf-7e5b-9edb-85be8ad3f954",
  "timestamp": "2026-11-16T07:15:17.14122959Z"
}
```

Branch on `code`, and on `extensions` where it's present (for example `extensions.reason` or `extensions.error_code`). Never branch on `detail` wording. Log `request_id` for support.

A request body that isn't valid JSON, or has a field of the wrong type (such as a string where a number is expected), gets a different shape:

```json
{ "success": false, "error": { "code": "BAD_REQUEST", "message": "Invalid request body" }, "request_id": "req_…" }
```

Read the code from `code` or `error.code`, whichever is present.

## Codes

| Status | Code | Seen when | What to do |
|---|---|---|---|
| `400` | `VALIDATION_ERROR` | A field is missing or invalid, an amount is outside limits, a quote expired or was already used for a payout, a card was topped up or had its status changed too soon | Fix the request. `detail` and `extensions` say what's wrong. |
| `400` | `INVALID_AMOUNT` | The amount is invalid | Fix the amount. |
| `400` | `BAD_REQUEST` | The body isn't valid JSON, or a field has the wrong type | Fix the body. |
| `401` | `UNAUTHORIZED` | A missing header, a bad signature, an unknown client ID, or a timestamp too far from the server clock | Fix the signing, the headers or the clock. |
| `403` | `FORBIDDEN` | The request came from an IP address that isn't on the key's allowlist ("IP address not whitelisted") | Add the server's IP to the allowlist in the dashboard. Sandbox keys have an allowlist too, so CI runners with changing IPs get this. |
| `404` | `NOT_FOUND` | The ID doesn't exist | Check the ID. |
| `409` | `ALREADY_EXISTS`, `DUPLICATE_KEY_ERROR` | The `reference` was used already | The action already happened. Look the original up instead of sending again. |
| `422` | `INSUFFICIENT_FUNDS` | The balance can't cover a withdrawal or a payout finalize | Add funds, then retry with the same reference. |
| `422` | `PRECONDITION_FAILED` | A trading quote expired or was already used | Get a new quote. |
| `429` | `RATE_LIMIT_EXCEEDED` | Too many requests of one kind, such as sandbox deposit simulations past their hourly cap, or a second card for the same customer within 30 seconds | Wait until the time in `detail` or `extensions.retry_after_seconds`, then retry. For cards, `extensions.existing_card_id` is the card already created. |
| `5xx`, timeouts | | | Retry with the same reference and backoff. For a crypto-pair trading order, look it up with `GET /api/trading/orders/{reference}` first: the reference isn't checked there, so a resent order executes again. |

Since the November 5, 2026 response format change, each company gets either the current or the new error codes until its cutoff date. Handle both:

| Current | New |
|---|---|
| `PROVIDER_ERROR` | `PROCESSING_ERROR` |
| `BVN_PROVIDER_UNAVAILABLE` | `BVN_VERIFICATION_UNAVAILABLE` |

## Enterprise API errors

Enterprise errors have a different shape, with a lowercase `code`:

```json
{ "error": { "type": "authentication_error", "code": "not_authenticated", "message": "X-API-Key header is required" } }
```

See [enterprise](enterprise.md).
