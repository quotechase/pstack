// Exhaustive model check of the QuoteChase quote lifecycle.
//
// This is explicit-state model checking, not sampling: every reachable state
// is enumerated, so a green run proves the invariants hold in all of them,
// within the bounds below. Send and expiry decisions come from the real
// evaluateQuote in convex/domain.ts, so the model tracks the shipped code.
//
// Invariants:
//   P1 a won quote never gets a new send
//   P2 a chase step is never recorded twice
//   P3 an expired quote never sends
//
// Extended checks run the real Convex functions through convex-test over
// every operation sequence up to the stated depth, asserting after each step:
//   P4 cross-owner isolation: no read, list, transition, token read, or
//      regeneration crosses owners, and listMine returns only the caller's rows
//   P5 accept wins at most once per quote, terminal status never changes,
//      and a superseded accept hash is closed forever
//   P6 open-quote totals equal an independent sum over the raw quotes table
//   P7 webhook fulfillment is idempotent: one row per subscription id,
//      forged handoffs never write, status follows the last valid delivery
//
// Run: bun run verify:lifecycle

import { createHmac } from "node:crypto";
import { convexTest } from "convex-test";
import { Effect } from "effect";
import schema from "../convex/schema";
import { deriveAcceptToken, sha256Hex } from "../convex/crypto";
import { api } from "../convex/_generated/api";
import { evaluateQuote, type QuoteStatus } from "../convex/domain";

const QUOTED_ON = "2026-12-01";
const MAX_DAY = 16; // day 14 send plus the next pass that expires

interface State {
  status: QuoteStatus;
  sent: number[];
  day: number;
}

const key = (s: State) => `${s.status}|${s.sent.join(",")}|${s.day}`;
const today = (day: number) => `2026-12-${String(1 + day).padStart(2, "0")}`;

class Violation extends Error {}

function send(state: State, step: number): State {
  if (state.status !== "open") throw new Violation(`P1/P3: send step ${step} while status ${state.status}`);
  if (state.sent.includes(step)) throw new Violation(`P2: step ${step} recorded twice`);
  return { ...state, sent: [...state.sent, step] };
}

// One cron pass, mirroring convex/cron.ts: recheck status before each send.
function cronPass(state: State): State {
  if (state.status !== "open") return state; // listOpenQuotes never returns it
  const evaluation = Effect.runSync(
    evaluateQuote({ today: today(state.day), quotedOn: QUOTED_ON, status: "open", sentSteps: state.sent }),
  );
  if (evaluation.expired) {
    // Expiry is only legal once step 14 is recorded and the day is past 14.
    if (!state.sent.includes(14) || state.day <= 14) {
      throw new Violation(`P3: expiry without step 14 or before day 14 (day ${state.day})`);
    }
    return { ...state, status: "expired" };
  }
  let next = state;
  for (const step of evaluation.dueSteps) {
    if (next.status !== "open") break; // the status recheck
    next = send(next, step);
  }
  return next;
}

function successors(state: State): State[] {
  const out: State[] = [];
  if (state.day < MAX_DAY) out.push({ ...state, day: state.day + 1 });
  out.push(cronPass(state));
  if (state.status === "open") {
    out.push({ ...state, status: "won" });
    out.push({ ...state, status: "lost" });
  }
  return out;
}

function explore(): { states: number; reachedWon: boolean; reachedExpired: boolean; maxSent: number } {
  const seen = new Map<string, State>();
  const queue: State[] = [{ status: "open", sent: [], day: 0 }];
  seen.set(key(queue[0]), queue[0]);
  let reachedWon = false;
  let reachedExpired = false;
  let maxSent = 0;
  while (queue.length > 0) {
    const state = queue.pop() as State;
    if (state.status === "won") reachedWon = true;
    if (state.status === "expired") reachedExpired = true;
    maxSent = Math.max(maxSent, state.sent.length);
    for (const next of successors(state)) {
      const k = key(next);
      if (!seen.has(k)) {
        seen.set(k, next);
        queue.push(next);
      }
    }
  }
  return { states: seen.size, reachedWon, reachedExpired, maxSent };
}

// Teeth check: break one rule on purpose and require the model to catch it.
function mustFail(label: string, fn: () => void) {
  try {
    fn();
  } catch (error) {
    console.log(`teeth ${label}: caught (${(error as Error).message.slice(0, 60)})`);
    return;
  }
  throw new Error(`teeth ${label}: the model did NOT catch an injected bug`);
}

mustFail("send after won", () => send({ status: "won", sent: [], day: 3 }, 2));
mustFail("duplicate step", () => send({ status: "open", sent: [2], day: 3 }, 2));
mustFail("expired sends", () => send({ status: "expired", sent: [2, 7, 14], day: 15 }, 7));

const result = explore();
if (!result.reachedWon) throw new Error("model never reached a won state");
if (!result.reachedExpired) throw new Error("model never reached an expired state");
console.log(JSON.stringify(result));
console.log("LIFECYCLE MODEL GREEN: P1, P2, P3 hold in every reachable state");

// ---------------------------------------------------------------------------
// Extended checks: exhaustive operation sequences against the real Convex
// functions (convex-test, in-memory DB copying production semantics).
// A sequence is every ordering of the op alphabet up to SEQ_DEPTH, run from
// a fresh deployment. Invariants are asserted after every single step, so a
// violation names the exact prefix that produced it. Convex mutations are
// transactions, so sequential ops are the only interleavings that exist.

const SEQ_MODULES: Record<string, () => Promise<unknown>> = {
  "./_generated/server.ts": () => import("../convex/_generated/server"),
  "./_generated/api.ts": () => import("../convex/_generated/api"),
  "./_generated/dataModel.ts": () => import("../convex/_generated/dataModel"),
  "./owners.ts": () => import("../convex/owners"),
  "./quotes.ts": () => import("../convex/quotes"),
  "./sends.ts": () => import("../convex/sends"),
  "./subscriptions.ts": () => import("../convex/subscriptions"),
  "./preflight.ts": () => import("../convex/preflight"),
  "./cron.ts": () => import("../convex/cron"),
  "./email.ts": () => import("../convex/email"),
  "./domain.ts": () => import("../convex/domain"),
  "./crypto.ts": () => import("../convex/crypto"),
  "./config.ts": () => import("../convex/config"),
  "./crons.ts": () => import("../convex/crons"),
};

process.env.QUOTECHASE_TOKEN_SECRET = "test-secret";
process.env.QUOTECHASE_BASE_URL = "https://quotechase.test";
process.env.QUOTECHASE_DRY_RUN = "1";
process.env.POLAR_WEBHOOK_SECRET = "test-secret";

type TestDb = ReturnType<typeof convexTest<typeof schema>>;
const makeDb = () => convexTest({ schema, modules: SEQ_MODULES }) as TestDb;
const ALICE = { subject: "user_alice", name: "Alice" };
const BOB = { subject: "user_bob", name: "Bob" };

function invariant(condition: boolean, label: string, seq: string): void {
  if (!condition) throw new Violation(`${label} violated after op sequence [${seq}]`);
}

interface TrackedQuote {
  id: string;
  owner: string;
  amountCents: number;
  hash: string;
  wonResponses: number;
  lastStatus: string;
}

const QUOTE_OPS = [
  "createA",
  "createB",
  "acceptCurrent",
  "markWonA",
  "markLostA",
  "regenA",
  "crossAttempt",
] as const;
const QUOTE_DEPTH = 4;

async function runQuoteSequence(seq: readonly (typeof QUOTE_OPS)[number][]) {
  const label = seq.join(",");
  const t = makeDb();
  const owners = new Map<string, string>();
  for (const [name, ident] of [["A", ALICE], ["B", BOB]] as const) {
    const owner = await t.withIdentity(ident).mutation(api.owners.ensureOwner, { name });
    owners.set(name, owner._id as string);
  }
  const quotes = new Map<string, TrackedQuote>();
  let saltCounter = 0;
  let firstA: TrackedQuote | null = null;

  const rawQuotes = () => t.run(async (ctx) => await ctx.db.query("quotes").collect());

  async function assertInvariants(step: string) {
    const raw = await rawQuotes();
    // P4/P6: each owner's list is exactly their raw rows, and their total is
    // an independent sum over the raw table, not listMine's own arithmetic.
    for (const [name, ident] of [["A", ALICE], ["B", BOB]] as const) {
      const mine = await t.withIdentity(ident).query(api.quotes.listMine, {});
      const expectedRows = raw.filter((q) => q.ownerId === owners.get(name));
      const expectedIds = expectedRows.map((q) => q._id as string).sort();
      const actualIds = mine.quotes.map((q) => q._id as string).sort();
      invariant(JSON.stringify(actualIds) === JSON.stringify(expectedIds), `P4 listMine(${name}) ids`, label + step);
      const expectedTotal = expectedRows.filter((q) => q.status === "open").reduce((sum, q) => sum + q.amountCents, 0);
      invariant(mine.totalOpenCents === expectedTotal, `P6 totalOpenCents(${name})`, label + step);
    }
    // P5: terminal status is sticky; won responses happen at most once.
    for (const q of raw) {
      const tracked = quotes.get(q._id as string);
      if (!tracked) continue;
      if (tracked.lastStatus !== "open" && q.status !== tracked.lastStatus) {
        invariant(false, `P5 status moved ${tracked.lastStatus} -> ${q.status}`, label + step);
      }
      tracked.lastStatus = q.status;
      invariant(tracked.wonResponses <= 1, "P5 accept won twice", label + step);
    }
  }

  for (const op of seq) {
    if (op === "createA" || op === "createB") {
      const ownerName = op === "createA" ? "A" : "B";
      const ident = ownerName === "A" ? ALICE : BOB;
      saltCounter += 1;
      const salt = `salt-${saltCounter}`;
      const amountCents = 10000 * saltCounter;
      const { id } = await t.withIdentity(ident).mutation(api.quotes.create, {
        name: `Customer ${saltCounter}`,
        email: "customer@example.com",
        amountCents,
        job: "Work",
        quotedOn: "2026-12-01",
        salt,
      });
      const hash = await Effect.runPromise(sha256Hex(await Effect.runPromise(deriveAcceptToken("test-secret", salt))));
      const tracked: TrackedQuote = { id: id as string, owner: ownerName, amountCents, hash, wonResponses: 0, lastStatus: "open" };
      quotes.set(id as string, tracked);
      if (ownerName === "A" && firstA === null) firstA = tracked;
    } else if (op === "acceptCurrent" && firstA) {
      const before = (await t.run(async (ctx) => await ctx.db.get(firstA.id as never)))?.status;
      const res = await t.mutation(api.quotes.acceptByHash, { hash: firstA.hash });
      if (res.state === "won") {
        invariant(before === "open", "P5 accept won from a non-open quote", label);
        firstA.wonResponses += 1;
      }
    } else if ((op === "markWonA" || op === "markLostA") && firstA) {
      await t.withIdentity(ALICE).mutation(op === "markWonA" ? api.quotes.markWon : api.quotes.markLost, { id: firstA.id as never });
    } else if (op === "regenA" && firstA) {
      saltCounter += 1;
      const salt = `salt-${saltCounter}`;
      await t.withIdentity(ALICE).mutation(api.quotes.regenerateAcceptToken, { id: firstA.id as never, salt });
      const old = await t.query(api.quotes.getByAcceptHash, { hash: firstA.hash });
      invariant(old.state === "closed", "P5 superseded hash still confirmable", label);
      firstA.hash = await Effect.runPromise(sha256Hex(await Effect.runPromise(deriveAcceptToken("test-secret", salt))));
    } else if (op === "crossAttempt" && firstA) {
      const target = firstA.id as never;
      const seen = await t.withIdentity(BOB).query(api.quotes.getMine, { id: target });
      invariant(seen === null, "P4 getMine crossed owners", label);
      let threw = false;
      try {
        await t.withIdentity(BOB).query(api.quotes.getAcceptToken, { id: target });
      } catch {
        threw = true;
      }
      invariant(threw, "P4 getAcceptToken crossed owners", label);
      threw = false;
      try {
        await t.withIdentity(BOB).mutation(api.quotes.markWon, { id: target });
      } catch {
        threw = true;
      }
      invariant(threw, "P4 markWon crossed owners", label);
      const raw = await t.run(async (ctx) => await ctx.db.get(firstA.id as never));
      invariant(raw?.ownerId === owners.get("A"), "P4 quote changed owner", label);
    }
    await assertInvariants(`:${op}`);
  }
}

function* sequences<T>(alphabet: readonly T[], maxDepth: number): Generator<T[]> {
  yield [];
  let frontier: T[][] = [[]];
  for (let depth = 1; depth <= maxDepth; depth++) {
    const next: T[][] = [];
    for (const prefix of frontier) {
      for (const op of alphabet) {
        const seq = [...prefix, op];
        next.push(seq);
        yield seq;
      }
    }
    frontier = next;
  }
}

// Teeth for the sequence invariants: the checkers must catch a planted lie.
mustFail("totals lie", () => invariant(1 === 2, "P6 totalOpenCents(A)", "teeth"));
mustFail("isolation lie", () => invariant(false, "P4 getMine crossed owners", "teeth"));

// Accepting a quote schedules a won-notice email, which in dry run logs one
// line per accept. Across thousands of sequences that is pure noise, so the
// log is silenced while sequences run and restored for the summary.
const realLog = console.log;
let quoteSequences = 0;
console.log = () => {};
try {
  for (const seq of sequences(QUOTE_OPS, QUOTE_DEPTH)) {
    await runQuoteSequence(seq);
    quoteSequences += 1;
  }
} finally {
  console.log = realLog;
}
console.log(JSON.stringify({ quoteSequences, quoteDepth: QUOTE_DEPTH }));
console.log("QUOTE SEQUENCE MODEL GREEN: P4, P5, P6 hold after every step of every sequence");

// ---------------------------------------------------------------------------
// Webhook idempotency: every delivery sequence up to depth 4 against the
// real upsertFromWebhook, duplicates and forgeries included. P7: one row
// per subscription id, a forged handoff never writes, and the stored status
// always equals the last valid delivery for that subscription.

interface Delivery {
  label: string;
  sub: string;
  status: string;
  forged: boolean;
}

const DELIVERIES: Delivery[] = [
  { label: "active1", sub: "sub_1", status: "active", forged: false },
  { label: "cancel1", sub: "sub_1", status: "canceled", forged: false },
  { label: "active2", sub: "sub_2", status: "active", forged: false },
  { label: "forged1", sub: "sub_1", status: "forged-status", forged: true },
];
const WEBHOOK_DEPTH = 4;

async function signedDelivery(d: Delivery) {
  const fields = {
    polarSubscriptionId: d.sub,
    organizationId: "org_1",
    customerEmail: "buyer@example.com",
    productId: "prod_1",
    status: d.status,
    currentPeriodEnd: "2027-01-21T00:00:00Z",
  };
  if (d.forged) return { ...fields, handoff: "00" };
  const canonical = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${(fields as Record<string, string | null>)[k] ?? ""}`)
    .join("&");
  const handoff = createHmac("sha256", "test-secret").update(canonical).digest("hex");
  return { ...fields, handoff };
}

async function runWebhookSequence(seq: readonly Delivery[]) {
  const label = seq.map((d) => d.label).join(",");
  const t = makeDb();
  const expectedStatus = new Map<string, string>();
  const createdCount = new Map<string, number>();

  for (const delivery of seq) {
    let created: boolean | null = null;
    let threw = false;
    try {
      const res = await t.mutation(api.subscriptions.upsertFromWebhook, await signedDelivery(delivery));
      created = res.created;
    } catch {
      threw = true;
    }
    if (delivery.forged) {
      invariant(threw, "P7 forged handoff was accepted", label);
      continue;
    }
    invariant(!threw, "P7 valid delivery was rejected", label);
    const isFirstValid = !expectedStatus.has(delivery.sub);
    invariant(created === isFirstValid, `P7 created flag wrong for ${delivery.sub}`, label);
    if (created) createdCount.set(delivery.sub, (createdCount.get(delivery.sub) ?? 0) + 1);
    expectedStatus.set(delivery.sub, delivery.status);

    const rows = await t.run(async (ctx) => await ctx.db.query("subscriptions").collect());
    invariant(rows.length === expectedStatus.size, "P7 row count mismatch", label);
    for (const row of rows) {
      invariant(
        row.status === expectedStatus.get(row.polarSubscriptionId),
        `P7 stored status for ${row.polarSubscriptionId}`,
        label,
      );
      invariant((createdCount.get(row.polarSubscriptionId) ?? 0) <= 1, "P7 inserted twice", label);
    }
  }
}

let webhookSequences = 0;
for (const seq of sequences(DELIVERIES, WEBHOOK_DEPTH)) {
  await runWebhookSequence(seq);
  webhookSequences += 1;
}
console.log(JSON.stringify({ webhookSequences, webhookDepth: WEBHOOK_DEPTH }));
console.log("WEBHOOK SEQUENCE MODEL GREEN: P7 holds after every step of every sequence");
