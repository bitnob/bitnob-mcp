// The parts of API responses the hand-written tools read. Fields are
// optional because the API can leave them out.

import type { ApiResponse } from "./client.js";
import { ToolError } from "./errors.js";

export interface WhoAmI {
  environment?: string;
  [key: string]: unknown;
}

export interface Payout {
  quote_id: string;
  id?: string;
  status?: string;
  amount?: string;
  from_asset?: string;
  settlement_amount?: string;
  to_currency?: string;
  fees?: string;
  fee_currency?: string;
  source_fee?: string;
  total_amount?: string;
  exchange_rate?: unknown;
  expires_at?: string;
  address?: string;
  deposit_amount?: string;
  country?: string;
  beneficiary?: Record<string, unknown>;
}

export interface Customer {
  id: string;
  email?: string;
  first_name?: string;
  last_name?: string;
  phone_number?: string;
  created_at?: string;
}

export interface CardKyc {
  normalized_status?: string;
  status?: string;
  reason?: string;
  rejection_details?: unknown[];
  verification_link?: string;
  verification_link_expires_at?: string;
}

export interface Card {
  id: string;
  status?: string;
  balance_amount?: string;
  balance_currency?: string;
  masked_pan?: string;
}

export interface SimulatedDeposit {
  transaction?: { amount?: string; currency?: string; status?: string; transaction_id?: string };
}

export interface AddressPage {
  addresses?: { address?: string }[];
  next_cursor?: string;
  has_more?: boolean;
}

export interface Withdrawal {
  transaction_id?: string;
  status?: string;
  amount?: string;
  currency?: string;
}

// data from a response, or a clear error naming the request when it's
// missing, instead of "Cannot read properties of undefined".
export function data<T>(res: ApiResponse, request: string): T {
  const d = (res.body as { data?: unknown } | null | undefined)?.data;
  if (!d || typeof d !== "object") {
    throw new ToolError({ error: `${request} returned no data object.`, status: res.status, request });
  }
  return d as T;
}

// One object inside data, such as data.payout or data.card.
export function dataField<T>(res: ApiResponse, request: string, field: string): T {
  const d = data<Record<string, unknown>>(res, request)[field];
  if (!d || typeof d !== "object") {
    throw new ToolError({ error: `${request} returned no data.${field}.`, status: res.status, request });
  }
  return d as T;
}
