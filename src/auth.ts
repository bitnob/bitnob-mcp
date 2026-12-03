import { createHmac, randomBytes } from "node:crypto";

export interface BusinessCredentials {
  clientId: string;
  clientSecret: string;
}

/**
 * Headers for a Bitnob Business API request. The signature is the hex
 * HMAC-SHA256 of `CLIENT_ID:TIMESTAMP:NONCE:BODY`, keyed with the client
 * secret. `body` must be the exact string sent, or "" when there's no body.
 */
export function businessHeaders(creds: BusinessCredentials, body = ""): Record<string, string> {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = randomBytes(16).toString("hex");
  const signature = createHmac("sha256", creds.clientSecret)
    .update(`${creds.clientId}:${timestamp}:${nonce}:${body}`)
    .digest("hex");
  return {
    "X-Auth-Client": creds.clientId,
    "X-Auth-Timestamp": timestamp,
    "X-Auth-Nonce": nonce,
    "X-Auth-Signature": signature,
    "Content-Type": "application/json",
  };
}
