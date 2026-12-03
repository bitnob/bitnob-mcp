# Enterprise API

The Enterprise API manages non-custodial wallets with policy-governed signing. It's a separate API from the Business API, with its own base URL, keys, auth and error format.

| | |
|---|---|
| Base URL | `https://api.platform.bitnob.com` |
| Auth | `X-API-Key: <your key>` on every request |
| Writes | `POST`, `PATCH` and `DELETE` also need `Idempotency-Key: <unique value>`, such as a UUID |

## Check a key

`GET /me` returns the key's `id`, `name`, `organization_id`, `scopes`, `api_version`, `created_at` and `last_used_at`. Call it first: a `200` means the key works, and `scopes` says what it may do.

```javascript
const res = await fetch("https://api.platform.bitnob.com/me", {
  headers: { "X-API-Key": process.env.BITNOB_ENTERPRISE_API_KEY },
});
const me = await res.json(); // { id, name, organization_id, scopes, ... }
```

## Errors

Errors are `{ "error": { "type", "code", "message" } }`, with lowercase codes:

| Status | `error.code` | Meaning |
|---|---|---|
| `401` | `not_authenticated` | No `X-API-Key` header, or the key isn't valid |
| `400` | `idempotency_key_required` | A write without an `Idempotency-Key` header. Nothing happened. |

Reuse the same `Idempotency-Key` when you retry the same write.

## Wallets, policies and gas sponsorship

For wallets, transactions, policies and gas stations, follow the Enterprise guides: https://www.bitnob.dev/docs/platform/overview
