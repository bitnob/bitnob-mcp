# Trading

Convert between BTC, USDT, USDC and NGN in your balance. Trading quantities and prices are decimal strings in major units. See [amounts](amounts.md). `bitnob()` below is the signing helper from [auth](auth.md), changed to throw on a non-2xx response.

## Trade

<!-- snippet: tests/snippets/trade.mjs -->
```javascript
const pair = { base_currency: "USDT", quote_currency: "NGN", side: "buy", quantity: "1" };

// 1. Quote. side and quantity are relative to the base currency: this buys
//    1 USDT and pays in NGN. quantity is a decimal string in major units.
const { data: { quote } } = await bitnob("POST", "/api/trading/quotes", pair);
// quote.exchange.send_quantity is what you pay (NGN) and receive_quantity is
// what you get (USDT). Show them, and place the order before quote.expires_at.

// 2. Order with the same fields, the quote_id and your reference.
const reference = `trade-${crypto.randomUUID()}`; // store it before ordering
const { data: { order } } = await bitnob("POST", "/api/trading/orders", {
  ...pair,
  quote_id: quote.id,
  reference,
});
// order.status is "filled" when the trade has executed.
```

A quote response, shortened:

```json
{
  "quote": {
    "id": "a84773cb-5ce1-493c-a264-f4694d6a9efc",
    "base_currency": "BTC",
    "quote_currency": "USDC",
    "side": "SELL",
    "quantity": "0.0001",
    "price": "64279.278165",
    "expires_at": "2026-11-16T10:18:31.710207773Z",
    "exchange": {
      "send_quantity": "0.0001",
      "send_currency": "BTC",
      "receive_quantity": "6.427927",
      "receive_currency": "USDC"
    }
  }
}
```

The order response has `order` (with `status`, `filled_quantity` and `remaining_quantity`) and `fills`. Set `quantity_in_base_units: true` on the quote to send `quantity` in the smallest unit instead.

- **Pairs.** `GET /api/trading/pairs` lists every direction you can quote (`from_currency`, `to_currency`), with `limits` for the NGN side. Check it rather than hardcoding pairs. A quote on an NGN pair carries `route`, the currencies the money passes through, such as `["BTC", "USD", "NGN"]`.
- **Prices.** `GET /api/trading/prices` returns indicative `prices` for the crypto pairs (`base_currency`, `quote_currency`, `price`, `as_of`) without creating a quote.
- **Minimums.** Each pair has a minimum quantity, such as 0.0001 BTC or 10 USDC for USDC/USDT. A smaller quote fails with `400` `VALIDATION_ERROR` "Quote quantity too small: minimum …".
- **Quote expiry.** Read `expires_at`: crypto pair quotes and NGN pair quotes have very different windows, from minutes down to about 30 seconds. An order on an expired quote fails with `422` `PRECONDITION_FAILED` "quote has expired". A quote is used up by the order that fills it, and reusing it fails with `422` `PRECONDITION_FAILED` "Quote has been fully consumed".

## Look up and retry orders

`GET /api/trading/orders/{reference}` finds an order by your reference. `GET /api/trading/orders` lists them, with `orders`, `total_count`, `has_more` and `next_cursor`.

Retries behave differently by pair:

- **NGN pairs.** An order with a reference you've used before returns the original order with the same `id`, even with a new quote. Nothing executes twice.
- **Crypto pairs.** The reference isn't checked, so a second order executes. Before you resend after a timeout, look the order up with `GET /api/trading/orders/{reference}`.

Each trade shows up in `GET /api/transactions` as a `TRADE_DEBIT` of what you paid and a `TRADE_CREDIT` of what you received.
