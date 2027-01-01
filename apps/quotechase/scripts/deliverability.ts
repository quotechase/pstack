// Email deliverability check. Two legs:
//
// 1. DNS. Looks up SPF on the sender domain and the Resend DKIM record at
//    resend._domainkey.<domain>. Presence only, by record name.
// 2. Send. Only when RESEND_API_KEY, FROM_EMAIL, and TEST_EMAIL_TO are all
//    set. Sends one test email through Resend and reports the status class
//    only. The key and response bodies never appear.
//
// Env comes from process.env over apps/quotechase/.env.local.
// Exit 0 = every leg that ran passed, send included. 1 = a leg that ran
// failed. 2 = skipped or partial, missing names listed.
//
// Run: bun run verify:deliverability

import { resolveTxt } from "node:dns/promises";
import { readFileSync } from "node:fs";
import {
  classifyResendSend,
  hasDkimRecord,
  hasSpfRecord,
  senderDomain,
} from "../src/lib/deliverability";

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

const config = loadEnv();
const fromEmail = config.FROM_EMAIL?.trim() ?? "";
const domain = senderDomain(fromEmail);

if (!domain) {
  console.log("deliverability: SKIPPED, missing FROM_EMAIL with a valid domain");
  process.exit(2);
}

let failed = false;

async function lookup(name: string): Promise<string[][]> {
  try {
    return await resolveTxt(name);
  } catch {
    return [];
  }
}

const spf = hasSpfRecord(await lookup(domain));
console.log(`deliverability: SPF TXT on ${domain}: ${spf ? "found" : "MISSING"}`);
if (!spf) failed = true;

const dkimName = `resend._domainkey.${domain}`;
const dkim = hasDkimRecord(await lookup(dkimName));
console.log(`deliverability: DKIM TXT on ${dkimName}: ${dkim ? "found" : "MISSING"}`);
if (!dkim) failed = true;

const testTo = config.TEST_EMAIL_TO?.trim() ?? "";
const resendKey = config.RESEND_API_KEY?.trim() ?? "";
if (!testTo || !resendKey) {
  const missing = [!testTo && "TEST_EMAIL_TO", !resendKey && "RESEND_API_KEY"].filter(Boolean).join(", ");
  console.log(`deliverability: send leg SKIPPED, missing ${missing}`);
  console.log(failed ? "deliverability: FAIL (DNS leg)" : "deliverability: PARTIAL (DNS leg passed)");
  process.exit(failed ? 1 : 2);
}

let sendStatus = 0;
try {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resendKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: config.FROM_NAME?.trim() ? `${config.FROM_NAME.trim()} <${fromEmail}>` : fromEmail,
      to: [testTo],
      subject: "QuoteChase deliverability test",
      text: "This is the QuoteChase deliverability test email. If you can read this, the sender domain passes DNS and Resend accepted the send.",
    }),
  });
  sendStatus = response.status;
  await response.text();
} catch {
  console.log("deliverability: send leg FAIL network error talking to resend");
  process.exit(1);
}

const send = classifyResendSend(sendStatus);
console.log(`deliverability: send via resend status ${sendStatus}: ${send.ok ? "accepted" : `FAIL ${send.error}`}`);
if (!send.ok) failed = true;

console.log(failed ? "deliverability: FAIL" : "deliverability: PASS");
process.exit(failed ? 1 : 0);
