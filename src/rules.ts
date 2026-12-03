// Per-tool overrides on top of what the OpenAPI specs say. test/offline
// checks that every name here is still a tool in tools.json.

import { ToolError } from "./errors.js";

// Routes that return full card numbers or CVVs. They're never loaded, even
// if tools.json lists them: card data must not reach the AI (PCI DSS 3.3).
export const CARD_SECRET_PATHS = [/^\/api\/cards\/\{[^}]+\}\/(secure|details)$/];

// Generated tools that a hand-written tool replaces, so the AI doesn't see
// two tools for one job.
export const REPLACED_TOOLS = new Map([
  ["whoami_get", "whoami"],
  ["whoami_post", "whoami"],
  ["virtual_accounts_simulate_deposit", "simulate_deposit"],
]);

// POSTs that change nothing: they validate, decode, preview or estimate.
// They load without --allow-writes and skip the sandbox check.
export const READ_ONLY_POSTS = new Set([
  "addresses_validate",
  "lightning_decode_payment_request",
  "lightning_preview_payment",
  "lnurl_decode",
  "lnurl_encode",
  "lnurl_resolve",
  "enterprise_post_transactions_estimate_fee",
  "enterprise_post_policies_evaluate",
  "enterprise_post_policies_validate",
  "enterprise_post_policies_by_id_validate",
]);

// GETs that can create something, so they're treated as writes.
export const WRITING_GETS = new Set([
  // Creates a default risk profile when the organization has none.
  "enterprise_get_kyt_risk_profiles_default",
]);

// Tools that move money, cancel or disable something, or replace a secret.
// Clients that auto-approve non-destructive tools ask before these. DELETE
// routes are marked anyway.
export const DESTRUCTIVE_TOOLS = new Set([
  // Money out of a balance or a wallet.
  "cards_create", "cards_balance", "card_wallet_moves_create", "exchange_rates_execute_conversion", "lightning_pay",
  "lnurl_pay", "lnurl_issue_withdraw", "payouts_finalize", "trading_submit_order", "transfers_create_internal",
  "withdrawals_create", "enterprise_post_transactions", "enterprise_post_sponsored_transfers",
  "enterprise_post_sponsored_transfers_by_id_submit", "enterprise_post_gasstations_by_id_refill",
  "enterprise_post_gasstations_by_id_sponsor_broadcast", "enterprise_post_consolidation_rules_by_id_run",
  "enterprise_post_wallets_by_id_sign",
  // Raw node RPC can broadcast transactions.
  "nodes_proxy_rpc", "enterprise_post_rpc_by_chain_network",
  // Freeze, cancel, disable, or change what signing allows.
  "cards_set_status", "lnurl_cancel_withdraw", "lnurl_disable_domain", "enterprise_post_consolidation_rules_by_id_disable",
  "enterprise_post_policies_by_id_activate",
  // Replace a secret: the old one stops working.
  "enterprise_post_subscriptions_by_id_rotate_secret", "enterprise_post_webhooks_by_id_rotate_secret",
  // Change where money goes: a payee's account, or automatic sweeps of a
  // vault's funds to a destination.
  "beneficiaries_update", "enterprise_post_vaults_by_vault_id_consolidation_rules",
  "enterprise_patch_consolidation_rules_by_id", "enterprise_post_consolidation_rules_by_id_enable",
  // Weaken a control: where a cardholder's codes go, the key card details
  // are encrypted to, or how transactions are screened.
  "cards_update_contact", "cards_register_encryption_key", "enterprise_put_kyt_risk_profiles_by_id",
  // Change where webhook events go. Creating a webhook also returns its
  // signing secret, once, into the conversation.
  "enterprise_post_webhooks", "enterprise_patch_webhooks_by_id",
  "enterprise_post_subscriptions", "enterprise_patch_subscriptions_by_id",
]);

// Reads that work on live credentials without --production. Every other read
// returns account data (customers, cards, payouts, balances, transactions and
// so on) and needs --production unless the Business credentials are sandbox.
// The Enterprise API has no sandbox, so its other reads always need it. This
// is an allowlist so that a new endpoint is gated until someone opens it here.
// Only add reads that return no account data: reference lists, market rates,
// and calls that only decode, encode or validate what they're given.
export const OPEN_READS = new Set([
  // Hand-written: the server's own status, and a local signature check.
  "whoami", "verify_webhook_signature",
  // Business reference lists.
  "addresses_list_supported_chains", "cards_list_industries", "cards_list_occupations",
  "collections_list_supported_currencies", "virtual_accounts_list_supported_currencies",
  "customers_list_countries", "customers_list_states",
  "banks_list_payout_banks", "payouts_list_countries", "payouts_get_country_requirements",
  // Business market rates.
  "exchange_rates_get_rate", "exchange_rates_convert", "trading_list_pairs", "trading_get_prices",
  // Business calls that only decode, encode or validate their input.
  "addresses_validate", "lightning_decode_payment_request", "lnurl_decode", "lnurl_encode", "lnurl_resolve",
  // Enterprise: the API key's own details, and reference lists.
  "enterprise_get_me",
  "enterprise_get_assets", "enterprise_get_assets_chains", "enterprise_get_assets_by_id",
  "enterprise_get_insights_estimate_network_fees", "enterprise_get_kyt_categories",
  "enterprise_get_policies_schema", "enterprise_post_policies_validate", "enterprise_get_webhooks_event_types",
]);

// Whether a read needs --production on live credentials.
export function isSensitiveRead(tool: { name: string }): boolean {
  return !OPEN_READS.has(tool.name);
}

// One path segment from a caller's value. encodeURIComponent leaves "." and
// ".." alone, and URL parsing then collapses them, so "payouts/../finalize"
// would reach a different route. Refuse them, and empty values.
export function segment(name: string, value: unknown): string {
  if (value === undefined || value === null) throw new ToolError({ error: `${name} is required.` });
  const s = String(value);
  if (s === "" || s === "." || s === "..") throw new ToolError({ error: `${name} can't be "${s}".` });
  return encodeURIComponent(s);
}
