import { orNew, ToolError, withContext } from "../errors.js";
import { toMicroUnits } from "../format.js";
import { data, dataField, type Card, type CardKyc, type Customer } from "../responses.js";
import { segment } from "../rules.js";
import type { ToolContext, ToolDef } from "./types.js";

// Issues on the prepaid program, and names it on every call: the KYC status
// check, KYC and card creation. Prepaid cards open with $2 to $2,500
// (micro-units).
const CARD_PROGRAM = "prepaid";
const CARD_MIN_MICRO = 2_000_000;
const CARD_MAX_MICRO = 2_500_000_000;

export function issueCardTool({ config, api }: ToolContext): ToolDef | undefined {
  if (!config.business || !config.allowWrites) return undefined;
  return {
    name: "issue_card_for_customer",
    description:
      "Issues a USD virtual Visa card on the prepaid program: creates the customer (or uses customer_id), runs card KYC if the customer isn't approved yet, and creates the card. It returns as soon as the card is created, often while it's still pending: check it with cards_get, and don't call this tool again for the same card. " +
      "amount_usd is the card's opening balance, from $2 to $2,500. It's paid from your company balance with two fees at standard pricing: a $1 creation fee, and a top-up fee of $1 below $100 or 1% from $100. A $2 card takes $4. Your agreement with Bitnob can set different fees. Confirm the cost with the user first. " +
      "A new customer needs a real mailbox (placeholder domains are rejected) and an ID (id_type and id_number). " +
      "Customers are matched on email, phone number and ID number. If any of those already belongs to a customer with different details, the API returns that customer; this tool then stops without creating a card and says which details differ, so you can confirm with the user and retry with customer_id. " +
      "If KYC isn't approved yet, it stops and returns the KYC status and, when the customer has a page to complete, verification_link.",
    inputSchema: {
      type: "object",
      properties: {
        customer_id: { type: "string", description: "An existing customer. Leave out to create one from customer." },
        customer: {
          type: "object",
          description: "Details for a new customer.",
          properties: {
            first_name: { type: "string" },
            last_name: { type: "string" },
            email: { type: "string" },
            phone_number: { type: "string", description: "Without the country code, such as 8012345678." },
            dial_code: { type: "string", description: "Such as +234." },
            country: { type: "string", description: "Three-letter code, such as NGA." },
            date_of_birth: { type: "string", description: "YYYY-MM-DD" },
            line1: { type: "string" },
            city: { type: "string" },
            state: { type: "string" },
            id_type: { type: "string", description: "Such as bvn." },
            id_number: { type: "string" },
          },
          required: ["first_name", "last_name", "email", "phone_number", "dial_code", "country", "date_of_birth", "line1", "city", "state", "id_type", "id_number"],
        },
        employment_status: { type: "string", enum: ["employed", "self_employed", "unemployed", "retired", "student"] },
        occupation: { type: "string", description: "An occupation code from cards_list_kyc_occupations, such as 15-1132." },
        amount_usd: { type: "string", description: "Starting card balance in dollars, as a decimal string, such as \"2\"." },
        webhook_url: { type: "string", description: "Where this card's webhooks go." },
        reference: { type: "string", description: "Your unique reference for the card. Generated if left out and returned as reference_used, on success and on error; reuse it on retry." },
      },
      required: ["employment_status", "occupation", "amount_usd"],
    },
    annotations: { title: "Issue a virtual card", readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    write: true,
    api: "business",
    async run(args) {
      const micro = toMicroUnits(args.amount_usd);
      if (micro === undefined) throw new ToolError({ error: "amount_usd must be a decimal string with at most 6 decimal places, such as \"2\"." });
      if (micro < CARD_MIN_MICRO || micro > CARD_MAX_MICRO) throw new ToolError({ error: "amount_usd must be from 2 to 2500: a prepaid card opens with $2 to $2,500." });
      if (!args.customer_id && !args.customer) throw new ToolError({ error: "Pass customer_id or customer." });

      // What's been done so far. It's added to any error, so a retry can
      // pick up from there instead of starting over.
      const done: Record<string, unknown> = {};
      const started = Date.now();
      return withContext(done, async () => {
        let customerId: string = args.customer_id;
        if (!customerId) {
          done.failed_step = "create_customer";
          const sent = {
            ...args.customer,
            email: String(args.customer.email ?? "").trim(),
            first_name: String(args.customer.first_name ?? "").trim(),
            last_name: String(args.customer.last_name ?? "").trim(),
            phone_number: String(args.customer.phone_number ?? "").trim(),
          };
          const created = await api.call("business", "POST", "/api/customers", { step: "create_customer", body: { customer_type: "individual", ...sent } });
          const c = data<Customer>(created, "POST /api/customers");
          // A match on email, phone or ID number returns the existing
          // customer, and the other fields sent are ignored. Any difference
          // means a detail already belongs to someone else.
          const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();
          const digits = (v: unknown) => String(v ?? "").replace(/\D/g, "");
          const differs = [
            norm(c.email) !== norm(sent.email) && "email",
            norm(c.first_name) !== norm(sent.first_name) && "first_name",
            norm(c.last_name) !== norm(sent.last_name) && "last_name",
            c.phone_number !== undefined && digits(c.phone_number) !== digits(sent.phone_number) && "phone_number",
          ].filter(Boolean);
          if (differs.length) {
            throw new ToolError({
              error: "The email, phone number or ID number already belongs to another customer, so the API returned that customer instead of creating one. No KYC was run and no card was created.",
              details_that_differ: differs,
              existing_customer: { id: c.id, first_name: c.first_name, last_name: c.last_name },
              next_step: "Confirm with the user. To use that customer, retry with customer_id. Otherwise correct the details that are already in use.",
            });
          }
          customerId = c.id;
          // An existing customer with exactly these details comes back too.
          const createdAt = Date.parse(c.created_at ?? "");
          const reused = Number.isFinite(createdAt) && createdAt < started - 120_000;
          done[reused ? "customer_reused" : "customer_created"] = true;
        }
        done.customer_id = customerId;
        done.next_step = "Retry with this customer_id rather than the customer details.";

        // Check first: KYC is charged, so don't submit it again for a
        // customer who is already approved or under review.
        done.failed_step = "kyc_status";
        const statusPath = `/api/cards/kyc/${segment("customer_id", customerId)}`;
        let k = data<CardKyc>(await api.call("business", "GET", statusPath, { step: "kyc_status", query: { card_program: CARD_PROGRAM } }), `GET ${statusPath}`);
        if (k.normalized_status === "none" || k.normalized_status === undefined) {
          done.failed_step = "submit_kyc";
          const submitted = await api.call("business", "POST", "/api/cards/kyc", { step: "submit_kyc", body: {
            customer_id: customerId,
            card_program: CARD_PROGRAM,
            employment_status: args.employment_status,
            occupation: args.occupation,
            terms_of_service_accepted: true,
          } });
          k = data<CardKyc>(submitted, "POST /api/cards/kyc");
          done.kyc_submitted = true;
        }
        if (k.normalized_status === "rejected") {
          throw new ToolError({
            error: "Card KYC was rejected for this customer. No card was created.",
            kyc_status: "rejected",
            reason: k.reason || undefined,
            rejection_details: k.rejection_details?.length ? k.rejection_details : undefined,
            verification_link: k.verification_link || undefined,
            verification_link_expires_at: k.verification_link_expires_at || undefined,
            next_step: k.verification_link
              ? "Show the user the reason. The customer can retry at verification_link before it expires; then call this tool again with customer_id."
              : "Show the user the reason. Don't retry this tool: the customer's details need correcting first.",
          });
        }
        const customerFlags = {
          ...(done.customer_created ? { customer_created: true } : {}),
          ...(done.customer_reused ? { customer_reused: true } : {}),
        };
        if (k.normalized_status !== "approved") {
          return {
            customer_id: customerId,
            ...customerFlags,
            kyc_submitted: Boolean(done.kyc_submitted),
            kyc_status: k.normalized_status,
            verification_link: k.verification_link || undefined,
            verification_link_expires_at: k.verification_link_expires_at || undefined,
            next_step: k.verification_link
              ? "Card KYC isn't approved yet. Send the customer to verification_link before it expires, wait for the virtualcard.user.kyc.complete webhook, then call this tool again with customer_id."
              : "Card KYC is under review. Wait for the virtualcard.user.kyc.complete or virtualcard.user.kyc.failed webhook, then call this tool again with customer_id. Don't submit KYC again.",
          };
        }

        const reference = orNew(args.reference, "mcp");
        done.reference_used = reference;
        done.next_step = "Retry with this customer_id and the same reference. If outcome is unknown, first call cards_list with this reference to see whether the card was created.";
        done.failed_step = "create_card";
        const created = await api.call("business", "POST", "/api/cards", { step: "create_card", body: {
          card_type: "virtual",
          card_program: CARD_PROGRAM,
          customer_id: customerId,
          amount: micro,
          webhook_url: args.webhook_url,
          reference,
        } });
        // Return now rather than polling: polling can outlast the client's
        // request timeout, and a retry after that would create a second card.
        const card = dataField<Card>(created, "POST /api/cards", "card");
        if (card.status !== "pending" && card.status !== "active") {
          throw new ToolError({
            error: `The card was created with status ${card.status}, so it can't be used.`,
            card_id: card.id,
            status: card.status,
            next_step: "Show the user. Check the card with cards_get. Don't retry with this reference; a new card needs a new reference.",
          });
        }
        return {
          reference_used: reference,
          customer_id: customerId,
          ...customerFlags,
          card_id: card.id,
          status: card.status,
          balance_amount: card.balance_amount,
          balance_currency: card.balance_currency,
          masked_pan: card.masked_pan,
          next_step: card.status === "pending"
            ? "The card is being set up. Check it with cards_get and this card_id, or wait for the virtualcard.created.completed webhook. Don't call this tool again for it."
            : undefined,
        };
      });
    },
  };
}
