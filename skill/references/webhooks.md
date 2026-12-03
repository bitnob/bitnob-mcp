# Webhooks

Bitnob sends each event as a `POST` with a JSON body:

```json
{
  "event": "deposit.success",
  "event_id": "bcb1fae5-f4f0-4d66-953b-a6a6e51f8e4c",
  "data": { "…": "…" }
}
```

Every delivery has two headers:

| Header | Value |
|---|---|
| `x-bitnob-signature` | Hex HMAC-SHA512 of the raw request body, keyed with your webhook secret |
| `x-bitnob-event-id` | The same value as `event_id` in the body |

Verify the signature against the raw bytes before you parse JSON, because re-serialized JSON won't match. Record each `event_id` and skip events you've already handled: the same event can be delivered more than once.

## Node.js (Express)

<!-- snippet: tests/snippets/webhook-handler.mjs -->
```javascript
const app = express();
const handled = new Set(); // use your database in production

function verifyBitnobWebhook(rawBody, signatureHeader, secret) {
  const expected = Buffer.from(crypto.createHmac("sha512", secret).update(rawBody).digest("hex"));
  const received = Buffer.from(String(signatureHeader || ""));
  // Compare byte lengths: timingSafeEqual throws when they differ, and a
  // header with non-ASCII characters has more bytes than characters.
  return received.length === expected.length && crypto.timingSafeEqual(expected, received);
}

// express.raw keeps the exact bytes. Don't use express.json() on this route:
// re-serialized JSON won't match the signature.
app.post("/webhooks/bitnob", express.raw({ type: "*/*" }), async (req, res) => {
  if (!verifyBitnobWebhook(req.body, req.headers["x-bitnob-signature"], process.env.BITNOB_WEBHOOK_SECRET)) {
    return res.sendStatus(401);
  }
  const event = JSON.parse(req.body.toString("utf8"));
  if (handled.has(event.event_id)) return res.sendStatus(200); // already handled
  try {
    // Do the work (credit a deposit, update a payout), or queue it, before
    // you record the event. Reply quickly.
    await handleEvent(event);
  } catch {
    return res.sendStatus(500); // Bitnob retries a 5xx
  }
  handled.add(event.event_id);
  res.sendStatus(200);
});
```

If `express.json()` is mounted for the whole app, it parses the body first and the raw bytes are gone. Register the webhook route before it, or exclude the route.

## Python

<!-- snippet: tests/snippets/webhook-verify.py -->
```python
def verify_bitnob_webhook(raw_body: bytes, signature_header: str, secret: str) -> bool:
    """raw_body is the request body exactly as received, before any JSON parsing."""
    expected = hmac.new(secret.encode(), raw_body, hashlib.sha512).hexdigest()
    # Compare bytes: compare_digest raises TypeError on non-ASCII strings.
    return hmac.compare_digest(expected.encode(), (signature_header or "").encode())

# Flask:   verify_bitnob_webhook(request.get_data(), request.headers.get("x-bitnob-signature"), secret)
# FastAPI: verify_bitnob_webhook(await request.body(), request.headers.get("x-bitnob-signature"), secret)
```

## Events

Each product's events and payloads are in its reference file:

| Events | File |
|---|---|
| `payouts.initialized`, `payouts.processing`, `payouts.withdrawal.success`, `payouts.withdrawal.failed`, `payouts.withdrawal.expired` | [payouts](payouts.md) |
| `deposit.success`, `transfer.success`, `transfer.failed` | [stablecoins](stablecoins.md) |
| `virtualcard.*` | [cards](cards.md) |
| `virtual_account.deposit.success` | [virtual accounts](virtual-accounts.md) |
| `virtual_account.collection.failed` | [virtual accounts](virtual-accounts.md#mobile-money-collections-kes-and-ugx) |

Events can arrive out of order. Decide what to do from `event`, and don't let a later, non-final event undo a final one.
