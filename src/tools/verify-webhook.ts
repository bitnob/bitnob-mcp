import { createHmac, timingSafeEqual } from "node:crypto";
import { ToolError } from "../errors.js";
import type { ToolContext, ToolDef } from "./types.js";

export function verifyWebhookTool({ config }: ToolContext): ToolDef {
  return {
    name: "verify_webhook_signature",
    description: "Checks a Bitnob webhook signature locally: the hex HMAC-SHA512 of the raw request body, keyed with BITNOB_WEBHOOK_SECRET, compared with the x-bitnob-signature header. Pass the body exactly as received, before any JSON parsing. Never ask for the webhook secret or put it in the conversation.",
    inputSchema: {
      type: "object",
      properties: {
        raw_body: { type: "string", description: "The request body exactly as received." },
        signature: { type: "string", description: "The x-bitnob-signature header value." },
      },
      required: ["raw_body", "signature"],
    },
    annotations: { title: "Verify a webhook signature", readOnlyHint: true, openWorldHint: false },
    write: false,
    api: "business",
    async run(args) {
      // Only the environment variable: a secret passed in the call would let
      // a forged webhook bring its own key, and puts the secret in the transcript.
      const secret = config.webhookSecret;
      if (!secret) throw new ToolError({ error: "BITNOB_WEBHOOK_SECRET isn't set. Ask the user to add it to the server's environment and restart it." });
      if (typeof args.raw_body !== "string") throw new ToolError({ error: "raw_body must be the request body as a string." });
      const expected = Buffer.from(createHmac("sha512", secret).update(args.raw_body).digest("hex"));
      const received = Buffer.from(String(args.signature ?? ""));
      // Compare byte lengths: timingSafeEqual throws when they differ, and a
      // non-ASCII signature has more bytes than characters.
      const valid = received.length === expected.length && timingSafeEqual(expected, received);
      return { valid };
    },
  };
}
