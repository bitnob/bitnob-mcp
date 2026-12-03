// Checks that the configured credentials sign correctly and are sandbox
// credentials. Run: npm run smoke
import { request } from "../src/client.js";

const { BITNOB_CLIENT_ID: clientId, BITNOB_CLIENT_SECRET: clientSecret } = process.env;
if (!clientId || !clientSecret) {
  console.error("Set BITNOB_CLIENT_ID and BITNOB_CLIENT_SECRET (see .env.example).");
  process.exit(1);
}

const res = await request({ api: "business", method: "GET", path: "/api/whoami", business: { clientId, clientSecret } });
if (res.status !== 200) {
  console.error(`whoami returned ${res.status}`);
  process.exit(1);
}
const environment = (res.body as { data?: { environment?: string } } | undefined)?.data?.environment;
if (environment !== "sandbox") {
  console.error(`These credentials aren't sandbox credentials (environment: ${environment ?? "unknown"}).`);
  process.exit(1);
}
console.log("whoami ok: sandbox credentials");
