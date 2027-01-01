---
name: verify-quote-lifecycle
description: Exhaustive checks of QuoteChase's quote lifecycle, cross-owner isolation, accept-token single use, webhook idempotency, and open-quote totals. Proves a won quote never gets a new send, a step is never recorded twice, an expired quote never sends, owners never see each other's quotes, an accept link wins at most once, duplicate Polar deliveries stay one row, and totals match an independent sum. Use after changing quote status transitions, the chase cron, expiry rules, owner scoping, accept tokens, totals, or Polar fulfillment.
---

# Verify the quote lifecycle

`apps/quotechase/scripts/lifecycle-check.ts` has three layers:

1. A lifecycle model that enumerates every reachable state of one quote, bounded at day 16. Send and expiry decisions come from the real `evaluateQuote` in `convex/domain.ts`.
2. Exhaustive operation sequences (depth 4, seven operations, two owners) run against the real Convex functions through convex-test. Invariants are asserted after every step of every sequence.
3. Exhaustive webhook delivery sequences (depth 4) against the real `upsertFromWebhook`, duplicates and forged handoffs included.

This is explicit-state model checking and exhaustive sequence testing against the shipped code, not sampling. It is not TLA+ or Lean: those toolchains are not installed here, and TLA+ downloads only from GitHub, which this network blocks. A green run is a proof over every reachable state and sequence within the bounds below, for the properties listed. It is not a proof that the app has no bugs outside those properties.

## Run it

From `apps/quotechase`:

```bash
bun run verify:lifecycle
```

It is also a section of `.cursor/skills/verify-quotechase/scripts/proof.sh`. Takes about 25 seconds. The won-notice dry-run log lines are silenced during sequences.

## Invariants

- P1. A won quote never gets a new send.
- P2. A chase step is never recorded twice.
- P3. An expired quote never sends, and expiry happens only after step 14 is recorded and past day 14.
- P4. Cross-owner isolation. `listMine` returns only the caller's rows, `getMine` returns null across owners, and token reads, regeneration, and transitions throw across owners without changing the quote.
- P5. Accept single use. `acceptByHash` returns `won` at most once per quote, only from `open`. Terminal status never changes afterwards, and a superseded hash is closed forever.
- P6. Totals. `totalOpenCents` equals an independent sum over the raw quotes table for that owner, after every operation.
- P7. Webhook idempotency. One subscription row per Polar subscription id, `created` is true exactly once, a forged handoff never writes, and the stored status always equals the last valid delivery.

## Exit codes

Exit 0 means every reachable state and sequence satisfies its invariants, the model reached both the won and expired states, and every injected-bug check was caught. A non-zero exit names the violated invariant or the injected bug the model failed to catch, which means the checker itself lost its teeth.

## Bounds and limits

- Lifecycle model: days 0 to 16, one quote. Expiry and the day 14 step happen inside that window.
- Quote sequences: depth 4 over create for either owner, accept, mark won, mark lost, regenerate, and a cross-owner attempt bundle. 2,801 sequences, each from a fresh deployment. Depth 5 was run once during development (19,608 sequences, green) and dropped for harness runtime.
- Webhook sequences: depth 4 over active, canceled, second-subscription, and forged deliveries. 341 sequences.
- Convex mutations are transactions, so sequential operations are the only interleavings at mutation granularity. The model matches that guarantee.

## Unprovable here

These properties are outside the model. A green run says nothing about them:

- The window inside the cron email action between its status recheck and the Resend HTTP call. A customer can accept in that window and the email still sends. The recheck shrinks the window. It cannot close it, because the send happens outside any database transaction.
- Email delivery to an inbox, and Resend or Polar availability. Covered by the live probes in `verify-quotechase`, not by this checker.
- Browser rendering, WorkOS session handling, and anything outside the Convex functions and `evaluateQuote`.
- Clock behavior beyond day-granularity dates. All date math uses `quotedOn` plus whole days.
- Multi-device sessions. Same-owner concurrency collapses to the same operation alphabet, so the sequence check covers it at mutation granularity.
