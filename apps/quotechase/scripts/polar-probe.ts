// Polar credential probe. Validates the configured mode and token against
// the real Polar API by creating one unpaid checkout through the same call
// the checkout route makes. No payment is taken and the checkout URL is
// discarded. Output names the mode and status class only. The token and
// response bodies never appear.
//
// Env comes from process.env over apps/quotechase/.env.local.
// Exit 0 = token accepted and product found. 1 = a real check failed.
// Exit 2 = skipped, required names missing (listed).
//
// Run: bun run verify:polar

import { readFileSync } from "node:fs";
import { classifyPolarProbe, polarApiBaseUrl, polarCheckoutUrl, polarModeName } from "../src/lib/polar";

function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 1) continue;
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[trimmed.slice(0, eq).trim()] = value;
  }
  return out;
}

function loadEnv(): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = {};
  try {
    Object.assign(merged, parseDotenv(readFileSync(".env.local", "utf8")));
  } catch {
    // No .env.local. process.env alone is the config, as in production.
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}

const REQUIRED = ["POLAR_ACCESS_TOKEN", "POLAR_ORGANIZATION_ID", "POLAR_PRODUCT_SOLO_ID"] as const;
const config = loadEnv();
const missing = REQUIRED.filter((name) => !config[name]?.trim());

if (missing.length > 0) {
  console.log(`polar probe: SKIPPED, missing ${missing.join(", ")}`);
  process.exit(2);
}

const base = polarApiBaseUrl(config);
const mode = polarModeName(config);
const successUrl = `${config.QUOTECHASE_BASE_URL?.trim().replace(/\/+$/, "") || "https://example.invalid"}/?checkout=success`;

let status = 0;
let body = "";
try {
  const response = await fetch(polarCheckoutUrl(base), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.POLAR_ACCESS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      organization_id: config.POLAR_ORGANIZATION_ID,
      products: [config.POLAR_PRODUCT_SOLO_ID],
      success_url: successUrl,
    }),
  });
  status = response.status;
  body = await response.text();
} catch {
  console.log(`polar probe: mode ${mode}, FAIL network error talking to the polar api`);
  process.exit(1);
}

const result = classifyPolarProbe(status, body);
if (result.ok) {
  console.log(`polar probe: mode ${mode}, status ${status}, unpaid checkout created, PASS`);
  process.exit(0);
}
console.log(`polar probe: mode ${mode}, status ${status}, FAIL ${result.error}`);
process.exit(1);
