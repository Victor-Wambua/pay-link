# Case study: Pay Link

## The problem

Sellers on WhatsApp and Instagram collect money by sending a number and asking for a screenshot. The failure is concrete: a
one-person business ships goods against an edited image, or loses a sale because a buyer mistyped a number, or cannot say at the end
of the day what actually came in. Paying and checking are two manual steps with a screenshot in between.

Pay Link makes the two steps one: a link (or QR) for an amount, an M-Pesa prompt on the buyer's own phone, and a receipt whose code
anyone can check. The product definition, written before any code, is `docs/PRODUCT.md`. Nobody has used it yet: every user claim in
this repository is an assumption, marked as one.

## Constraints

- **No real money, no real people.** The payment service is the owner's `mpesa-gateway` in mock mode. A real prompt is opt-in only.
- **Free-plan limits** on Cloudflare: 10 ms of CPU per request, 50 subrequests, 100,000 requests a day.
- **Cheap phones and patchy data** (and WhatsApp's in-app browser): a shell of 31 KB of JavaScript (gzipped), nothing from a third party,
  an offline shell, and pages that survive a reload halfway through a payment.
- **A buyer who has never heard of the seller** has to be able to decide whether to type a number.
- One builder, one pass: reuse what already worked (KioskPay's gateway client, PIN sign-in, cron re-check) and spend the effort on what is new.

## Key decisions and trade-offs

The full records are in `docs/DECISIONS.md`. The four that mattered most:

1. **The single-use race.** The brief's hardest line is "a single-use link cannot be paid twice". I wrote the money invariants and the
   race tests before any screen existed. The design that survived: a claim on the link taken with one conditional `UPDATE`; the decision
   "does this success count" made inside the statement that records it; a partial unique index as a backstop. The trade-off is honest: once
   a buyer approves a prompt the money has moved, so when two prompts are both approved Pay Link cannot undo the second. It stores it as
   not counted, issues no receipt and puts it in front of the owner. That is a better failure than an exception and a lost payment.
2. **Never "paid" on a guess.** The gateway says `succeeded` only after its own verification, which can take tens of seconds. The buyer page
   has a state for that window (Confirming), never says Paid early, and a payment under review is never moved by code. A success whose amount
   or reference differs from the request, or that carries a late-success flag or no receipt number, goes to review too.
3. **Unknown is not failed.** When the gateway returns an HTML error page, the payment is stored first and the same request is re-sent with the
   same key. After the window it needs a person. The buyer is told "as far as we know you have not been charged", then "do not pay again".
4. **Receipts as the answer to fake screenshots.** A receipt exists only for a counted, gateway-verified payment (a database trigger enforces it),
   is immutable, and carries a verify code derived from a signature. The check page answers "genuine" without showing a buyer's number.

What I chose not to build: refunds, split payments, real identity checks, SMS. Each is a non-goal with a reason in `docs/PRODUCT.md`.

## What went wrong, and how it was found

- **Eight identical submissions in parallel returned `payment_open` for seven of them.** The test for "double submit" passed for sequential
  taps and failed for a burst: the losers of the race reported a refusal instead of finding the winner's payment. Fixed by looking the payment
  up by its key before reporting a refusal. Regression test: `test/payments.test.ts`, "survives a burst of identical submissions in parallel".
- **The description rule let a phone number through** if it was typed as "send to0712345678" (a word boundary that is not there). Found by a table
  test, fixed with a lookbehind, and the case stays in the table.
- **The CSV export showed the verify code in its raw form** while the app showed it grouped. Found by a test that matched the export against
  the pattern a person would type. Fixed in the export.
- **Header and table wrapping at 390 px.** The first screenshots showed "Lo ck" on a button and "TIM E" in a table head. The screenshots exist for this
  reason: nothing in the test suite measures how a word breaks.
- **A layout shift of 0.08 on the buyer page** because a notice arrived after the page. Found by measuring, fixed by bringing the notice with the link.
  Now 0 in the lab.
- **A console warning on every page in a newer Chromium** (an obsolete `Permissions-Policy` feature). My local Chromium was silent; CI's was not.
  Found because the end-to-end suite fails on any console warning.
- **Dependabot opened pull requests within minutes of the push**, which is the point of having it, but a reminder that a new repository is
  never quiet.

I also checked that the race tests are not decoration: with the "counted" guard removed from the SQL, three of them fail and the unique index
raises. That mutation check is recorded in `docs/ACCEPTANCE.md`.

## Results (measured, lab, on the builder's machine)

| What                                                       | Number                                                                                                                                        |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Shell JavaScript, gzipped                                  | 31.5 KB (budget 150 KB); first load about 36 KB gzipped in total                                                                              |
| Buyer page, mobile profile (4x CPU, Slow 4G), local Worker | LCP 776 ms, layout shift 0, slowest tap while paying 56 to 200 ms across three runs (a proxy for INP; the top of that range is at the budget) |
| Offline reload of the shell                                | visible in 24 ms                                                                                                                              |
| Unit tests (pure logic)                                    | 170, covering 100 % of lines and 97.7 % of branches of `shared/` and `worker/domain/`                                                         |
| Integration tests (Workers runtime, real D1)               | 142                                                                                                                                           |
| End-to-end tests (Chromium)                                | 18; plus 84 axe audits with 0 serious or critical issues                                                                                      |
| Production dependencies                                    | 3, all MIT; `npm audit`: 0 vulnerabilities                                                                                                    |

These are lab numbers from a laptop and a local Worker, not field data. Lighthouse was not run (see `docs/ACCEPTANCE.md`). Nothing here says how it feels on a
real mid-range Android phone inside WhatsApp.

## What I would do next

1. Put it in front of eight sellers and ten buyers (the validation plan is in `docs/PRODUCT.md`), starting with the question the whole product depends
   on: does a buyer trust a page that shows an unverified seller's name?
2. Run it on real handsets in WhatsApp's and Instagram's in-app browsers.
3. Tell the seller when a payment needs them (push or SMS), because "open the app and look" is the weakest part of the flow.
4. Replace the six-digit PIN with something stronger, and measure the Worker's CPU time on Cloudflare instead of reasoning from a laptop.
5. Reconcile against the gateway's feed, and add the two "should" items from the brief (expiry reminders, link templates).
