# Decisions

Short architecture decision records: context, options, decision, consequences. Numbers come from commands that were
run; where something was not measured, it says so.

## ADR 1. One Worker, D1 and a PWA (Pattern B)

**Context.** A buyer opens a link on one device while the seller watches on another, and both must see the same payment.
That needs shared state, so a static demo is not enough.

**Options.** (a) A static app with per-visitor state: cannot show a buyer and a seller on different phones. (b) A Node
server and Postgres: more to host and secure for a small product. (c) One Cloudflare Worker that serves `/api/*` and the
built app, with D1 (SQLite) and a cron trigger.

**Decision.** (c), as in KioskPay. Hono for routing, Preact for the app, no other framework. Three production
dependencies: `hono`, `preact`, `uqr` (QR encoder, MIT, no dependencies).

**Consequences.** Free-plan limits apply (10 ms CPU, 50 subrequests, 100,000 requests a day). The design stays inside
them: one gateway call per poll at most, 25 open payments checked per cron run. The deploy is the lead's job (no
Cloudflare resources are created by the build).

## ADR 2. The Worker holds the gateway's secret key; the browser never calls the gateway

**Context.** The gateway's publishable key is safe in a browser only because it is capped at KES 1,000 and rate limited.
A seller's link can be for more, and the product needs its own limits, roles and audit log.

**Decision.** The Worker calls the gateway server-side with the secret key (`GATEWAY_SECRET_KEY`), through one client
module (`worker/gateway/http.ts`, copied from KioskPay) behind an interface with an in-memory stub for tests.

**Consequences.** The gateway remains the source of truth for money; Pay Link copies its status and never decides that
a payment succeeded. The gateway's single demo merchant is shared with other demos, so payments are matched by gateway
payment id, never by reference alone.

## ADR 3. Persist first, then call: one batch writes the payment, its key and the claim

**Context.** A double tap, a reload, a slow network or a retried request must never send a second prompt.

**Decision.** `startPayment` writes the payment row (with its gateway `Idempotency-Key`) and, for a single-use link, the
claim on the link in **one D1 batch** before the gateway is called. The buyer page's `checkout_key` is unique per link.
The same key returns the same payment (HTTP 200), a different number or amount under the same key is refused (409).

**Consequences.** Found by a test while building: eight identical submissions in parallel produced a `payment_open`
refusal for seven of them instead of the same payment. The loser of a race now looks the payment up by key before it
reports a refusal (`test/payments.test.ts`, "survives a burst of identical submissions in parallel").

## ADR 4. A single-use link is claimed, and "counted" is decided in SQL

**Context.** Two buyers open a single-use link together. Both prompts can be approved. The invariant is "at most one
counted success", and a check followed by a write in JavaScript has a gap between the two.

**Options.** (a) Check in code, then insert. Races. (b) A unique index only. Prevents two counted rows, but the loser
gets an exception and no record that real money moved. (c) A claim on the link taken with one conditional `UPDATE`, plus
the decision "does this success count" made inside the statement that records it, plus a partial unique index as a backstop.

**Decision.** (c).

- **Claim:** `links.claim_payment_id` is set by a conditional `UPDATE ... WHERE claim is free, lapsed, or held by the same
number with no open attempt`. The payment is inserted by `INSERT ... SELECT` only if it holds the claim. If the
  insert is refused the claim is released in the same batch. Parallel buyers: exactly one wins.
- **Hold:** the claim lasts the gateway window, plus a 30 s margin, plus 5 minutes of late grace. A failed or cancelled
  attempt releases it at once. A timed-out one keeps it (a late approval can still arrive). A payment under review keeps
  it until a person decides.
- **Counted:** a success sets `counted = 1` only if `links.settled = 0` (single-use) or `paid_count < max_uses` (multi-use
  with a limit), evaluated in the same `UPDATE`. The receipt, the link's counters and the audit entries are conditional
  on `apply_token`, a random value only the winning writer of that statement holds.
- **Backstop:** `UNIQUE (link_id) WHERE counted = 1 AND single_use = 1`.

**Consequences.** Money that has already moved cannot be un-moved: when two prompts are both approved, the second success
is stored as `counted = 0` with the flag `paid_twice`, gets no receipt, and appears in the seller's needs-attention
list for a manual reversal (Pay Link has no refund call). That is rare by construction (the claim keeps a second buyer
from starting) and visible when it happens. The mutation check is recorded in `docs/ACCEPTANCE.md`: with the counted guard
removed, three race tests fail and the unique index raises.

## ADR 5. `needs_review` is never applied; a person decides

**Context.** The gateway reports `needs_review` for a late success, for a callback the verification query contradicts and
for an unknown push outcome. Marking those paid would be guessing with someone else's money.

**Decision.** A payment under review stays under review. The state machine refuses every move out of it, a gateway
`succeeded` that carries the `late_success` flag or no receipt number is treated as `needs_review`, and so is an answer
whose amount or reference differs from what was asked. The owner decides, with a note, and the decision is recorded under
their name:

- `received`: the seller saw the money in M-Pesa. A single-use link is consumed. It is stored as hand-entered, shown
  separately, never in the collected total, and never gets a receipt or a verify code.
- `not_received`: the link is released.
- `acknowledged`: for a second success on a single-use link, once the extra payment has been reversed.

**Consequences.** A buyer whose payment is under review is told not to pay again and is given a reference to show the
seller. Receipts therefore mean one thing only: the gateway said succeeded.

## ADR 6. When the gateway gives no clear answer

**Context.** In KioskPay a Cloudflare error 1042 (an HTML page, HTTP 404) left a sale waiting forever.

**Decision.** Reused from KioskPay: anything that is not a clear JSON answer is `unavailable` (outcome unknown), never
success and never failure. The create is re-sent with the **same** key and body, backing off 2 s, 4 s, 8 s, then every
15 s, until the gateway's window plus 30 s has passed. After that the payment is `needs_review` (`gateway_unreachable`)
and nothing is sent again, so a prompt cannot appear after the buyer has been told to check. A 429 on a re-send is
ignored because it says nothing about the first request.

**Consequences.** The buyer sees "No answer yet... as far as we know you have not been charged" with a Try now button,
then a plain "do not pay again" screen. The GatewayClient and the Worker are configured with
`compatibility_flags: ["global_fetch_strictly_public"]` so the Worker can call the gateway on workers.dev.

## ADR 7. Ids, receipts and verify codes are signed

**Context.** Link ids and receipt ids are public capabilities. A verify code is the answer to fake screenshots.

**Decision.** `worker/domain/ids.ts`:

- A link or receipt id is 80 random bits plus a 20-bit HMAC tag over (kind, random part), 20 lowercase Crockford base32
  characters. The tag is checked before any database read, so ids this deployment did not issue are refused cheaply.
  The random part is what makes a real id unguessable.
- A receipt carries a full HMAC `proof` over its fields. The verify code is 50 bits of it. Verification recomputes the
  proof and compares, so a row edited behind the application's back does not verify. Receipts cannot be updated or deleted
  (triggers), and cannot be inserted without a counted, succeeded payment of the same amount (trigger).
- The key is `SIGNING_SECRET`, a Worker secret. Rotating it makes every issued link and receipt unverifiable, so it is
  not rotated casually.

**Consequences.** What this does not do: it cannot stop someone copying a real link into a different QR. That is residual
risk R1 in `docs/THREATS.md`. The buyer page shows the seller name (marked unverified), the description and the amount before asking
for a number, which is the mitigation available without identity checks.

## ADR 8. PIN hashing, limits and sessions (reused from KioskPay)

**Context.** A six-digit PIN has one million values, so no work factor that fits a 10 ms CPU budget makes an offline guess
slow.

**Decision.** PBKDF2-SHA256 over `HMAC-SHA256(PIN_PEPPER, pin)` with a random 16-byte salt per user. The pepper is a Worker
secret, not in D1, so a leaked database alone cannot be used to test guesses. 20,000 iterations. Measured with
`npm run measure:pin` (Node 26, WebCrypto, Apple silicon, 30 runs each, 2026-11-28):

| Iterations | Median  | p95     |
| ---------- | ------- | ------- |
| 1,000      | 0.10 ms | 0.15 ms |
| 5,000      | 0.43 ms | 0.47 ms |
| 10,000     | 0.81 ms | 0.96 ms |
| 20,000     | 1.60 ms | 1.73 ms |
| 50,000     | 4.00 ms | 4.08 ms |
| 100,000    | 8.01 ms | 8.16 ms |

Cloudflare's servers may be slower and a request does more than hash, so 20,000 leaves room; the runtime refuses more than
100,000. CPU time cannot be measured inside a Worker (its timers do not advance during computation), so this was **not**
measured on Cloudflare. The iteration count is stored per user and can be raised later. Five wrong PINs lock a user for 30 s,
doubling per miss up to an hour; 20 failures per address per 15 minutes are refused; a lockout on the lock screen ends
the session. Sessions last 12 hours, lock after 3 minutes without use (status polls do not count as use), and write
actions carry a CSRF token checked against a hash stored with the session.

**Cookies and plain http.** Cookies are `HttpOnly`, `SameSite=Strict` and `Secure` on every https request, which is every real deployment. Over plain http
(only a local `wrangler dev`) the `Secure` flag is dropped, because Safari and other WebKit engines refuse a Secure cookie there even on localhost
(found when the WebKit run in CI could not sign in). `test/auth.test.ts` checks both cases.

## ADR 9. Limits at three levels

**Context.** Mobile carriers put many people behind one address, so a tight per-address limit would block honest buyers;
a loose one would not stop abuse.

**Decision.** Per link 12 attempts per 10 minutes, per buyer number 5 per 10 minutes (matching the gateway), per address 60 per
10 minutes. Verification: 30 lookups per address per 10 minutes. Reports: 5 per address per hour. Links: 60 per user per 10
minutes. Each is independent, so evading one does not lift another (`test/ratelimit.test.ts`).

**Consequences.** The 60-per-address figure is a judgement, not a measurement. A shared carrier address under heavy use could
hit it; the message says to wait a few minutes.

## ADR 10. Privacy by schedule, not by promise

**Decision.** The full number is kept encrypted (AES-256-GCM, key derived from `DATA_SECRET`, bound to its row) only so a lost
create can be re-sent: deleted when the payment settles, and at most 2 hours otherwise. The keyed hash (used for the per-number
limit and the single-use claim) is cleared after 24 hours unless the buyer ticked the opt-in to be recognised as a repeat buyer.
The hash and the masked copy are cleared after 13 months regardless. Payment rows are money records and are not deleted; receipts
hold no number at all. The cron job enforces this and `test/retention.test.ts` proves each step. The buyer can delete their
number from the receipt page.

**Consequences.** The 13-month figure is an assumption, not advice (see `docs/PRODUCT.md`).

## ADR 11. Days, time and the clock

**Decision.** Everything is stored in UTC milliseconds. Day boundaries are Nairobi midnight (UTC+3, no daylight saving), shared
between the Worker and the app in `shared/time.ts`. A receipt's day is the day it was paid; a payment's day is the day it was
created. The Worker's clock is injected (`deps.now`), so tests control time; the device's clock is used only to draw a countdown
from server-supplied times. The client cannot send a time that is stored (`test/public.test.ts`).

## ADR 12. Closing a day

**Decision.** A close is one immutable row. Its money figures (`collected_kes`, `paid_count`) are computed from the receipts
inside the same `INSERT ... SELECT` that stores the row, so the frozen total equals the receipts at that instant. A payment that
succeeds later is shown as "after close"; the frozen row never changes. A day cannot be closed while payments on it are still
waiting, and cannot be reopened. Closing twice returns the first close.

## ADR 13. No money is held, so the journal is the receipts

**Context.** The quality bar asks for an append-only double-entry journal or an equivalent ledger. KioskPay and the gateway keep
a double-entry journal because they move or account for balances. Pay Link holds none.

**Decision.** The equivalent here is: receipts (immutable, one per counted success), the append-only audit log, and totals
computed from receipts rather than stored. "Totals equal the sum of succeeded payments" holds by construction and is tested
(`test/receipts.test.ts`, `test/dashboard.test.ts`).

## ADR 14. Dependencies

`hono`, `preact`, `uqr`. Dev only: Vite and the Preact preset, TypeScript, ESLint, Prettier, Vitest with the Workers pool,
Playwright with axe, `fast-check` (property tests), `jsqr` (decodes the QR in a test), Wrangler. `npm audit` reports 0
vulnerabilities. Production licences: MIT, MIT, MIT (`npm run audit:deps`). No framework beyond Preact was added and none was
needed. Lighthouse is run with `npx` and is not a dependency.

## ADR 15. The demo resets itself

**Context.** The demo is a shared Worker. The lead's review found two problems with that: leftover test links from earlier visitors (one named "test"), and "Close the day",
which is irreversible, lets any visitor freeze the demo's figures for everyone. A per-visitor Reset (as on a static demo) does not apply because two devices must share state.

**Options.** (a) Delete rows by hand with `wrangler d1 execute` when someone notices. (b) A second cron trigger for a nightly reset. (c) Reuse the existing every-minute trigger and
have it reset once per Nairobi day, plus an owner-only button for an immediate reset.

**Decision.** (c). The Worker's one Cron Trigger already runs every minute, so the nightly reset adds **no** trigger (the free plan allows 5 per account across all Workers).
A one-row `demo_state` table remembers the Nairobi day of the last reset, so the first run after Nairobi midnight resets and later runs that night do not; a missed run is made up by the next.
The first look on a deployment that has none recorded only records today, so a deploy never wipes data by surprise. The reset deletes links, payments, receipts, reports and closed days,
clears counters and lockouts, restores the seller, and makes the sample links again; users, PINs, sessions and the audit log are kept and the audit log gains a `demo_reset` entry. It
exists only when `DEMO_MODE` is `"true"`.

**The hard part is the triggers.** Receipts, payments, links and day closes are undeletable by trigger, which is the point. Options: drop and recreate the triggers around the reset (a window
in which they do not exist), or give the triggers one narrow exception. The exception is a flag (`demo_state.resetting`) read by the four delete triggers and set to 1 only inside the reset's
one batch, which is a transaction. Nothing outside the batch can see it as 1, and a failed batch rolls it back (tested: a trigger that aborts midway leaves everything in place and the flag at 0).

**Consequences.** A reset removes payments still waiting for a buyer; their pages then say the link cannot be found. It also removes other visitors' sample payments by design. The audit
log grows without bound on a demo; retention of the audit log is not implemented. The Today screenshots in `docs/screenshots/` were taken before the "Demo data" card was added; the new state has its own image.

## What I would change with more time

1. **Real seller identity.** The display name is set by whoever deploys the app and is shown as unverified. A real service needs
   business checks, and the buyer page would show them.
2. **A stronger seller credential than six digits.** A passkey or passphrase, with the PIN kept as a quick unlock.
3. **A proper outbox for "tell the seller".** Today a seller finds out by opening the app. Web push or an SMS would close the loop for
   a payment under review. It was left out because real SMS is a non-goal here and push needs a notification service.
4. **Per-link social preview.** WhatsApp shows the generic card for a link. Rewriting the preview tags per link is straightforward but needs
   a decision about what a crawler may see of a private link.
5. **Reconcile against the gateway's feed.** The gateway exposes `GET /v1/feed`. Polling it as well as the payments the app knows
   about would catch a payment the app lost track of.
6. **Measure the Worker's CPU time on Cloudflare** and the 60-per-address limit under real carrier traffic, instead of reasoning
   from a laptop.
7. **Expiry reminders and link templates** (both "should" in the brief) are not built; "make another like this" covers part of templates.
