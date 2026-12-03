# Amounts

Amounts are strings unless the table says otherwise. Never parse an amount into a float. Use integers or a decimal library.

| Product | Fields | Format | Example |
|---|---|---|---|
| Balances and transactions | `available_balance`, `amount`, `fee` | Integer string, smallest unit | `"3173793"` = 3.173793 USDT |
| Withdrawals (`POST /api/withdrawals`) | `amount` | Integer string, smallest unit. Decimals are rejected. | `"1000000"` = 1 USDT |
| Stablecoin and bitcoin webhooks (`deposit.success`, `transfer.success`) | `amount`, `fee` | Integer string, smallest unit | `"1000000"` = 1 USDT |
| Virtual accounts | `amount`, `new_balance` | Integer string, kobo | `"1000000"` = ₦10,000 |
| Payouts, including payout webhooks | `amount`, `settlement_amount`, `fees` | Decimal string, major units | `"1"` = 1 USDT, `"129.56"` = KES 129.56 |
| Payouts | `cent_amount` | Integer string, minor units of the settlement amount | `"137310"` = ₦1,373.10 |
| Trading | `quantity`, `price` | Decimal string, major units | `"0.0001"` BTC |
| Cards, requests | `amount`, spend limits | JSON integer, micro-units (1 USD = 1,000,000). A string is rejected. | `2000000` = $2.00 |
| Cards, responses | `balance_amount`, `amount`, `card_limits` | Integer string, micro-units | `"2000000"` = $2.00 |
| Card webhooks | `amount`, `balanceAmount` | JSON integer, micro-units | `5000000` = $5.00 |
| Virtual account webhooks | `amount` | Integer string, kobo | `"1000000"` = ₦10,000 |
| Mobile money collections, requests | `amount` | JSON integer, base units (100 = 1 KES or 1 UGX). A string is rejected. | `150000` = KES 1,500 |
| Mobile money collections, responses | `amount`, `min_amount`, `max_amount` | Integer string, base units | `"150000"` = KES 1,500 |

Smallest units: BTC has 8 decimals (satoshis), USDT and USDC have 6, NGN has 2 (kobo). `GET /api/addresses/supported-chains` lists each chain's tokens and their decimals.
