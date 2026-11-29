# Pay Link

Payment links and QR codes for social sellers: a seller makes a link for an amount and shares it on WhatsApp, the buyer enters
their number and approves an M-Pesa prompt, and the seller gets a receipt code that proves it. It runs against a mock payment
service; no real money moves.

**[Live demo](https://pay-link.victorwambua004.workers.dev)** (a mock payment service; sign in with the demo PIN shown on the first screen) | **[Source](https://github.com/Victor-Wambua/pay-link)** | **[Case study](docs/CASE-STUDY.md)** |
[Decisions](docs/DECISIONS.md) | [Threat model](docs/THREATS.md) | [Acceptance](docs/ACCEPTANCE.md)

<p>
  <img src="docs/screenshots/pay-390-light.png" width="190" alt="Buyer page on a phone: a price tag with the seller's name, what it is for and the price, then one field for the buyer's number">
  <img src="docs/screenshots/states/confirming-light.png" width="190" alt="Buyer page saying Confirming your payment, not Paid">
  <img src="docs/screenshots/receipt-390-light.png" width="190" alt="Receipt with the amount, the M-Pesa receipt, a verify code and a QR code">
  <img src="docs/screenshots/share-390-dark.png" width="190" alt="Seller's share screen in the dark theme: QR code, link, Share on WhatsApp">
</p>
<p>
  <img src="docs/screenshots/today-1440-light.png" width="620" alt="Today on a desktop: collected total, outcomes, needs attention and recent payments">
</p>

## What it is, and who it is for

A seller on WhatsApp or Instagram agrees a price in a chat and then asks for a screenshot of the M-Pesa message. Buyers mistype
numbers, sellers lose track, and screenshots are easy to fake. Pay Link replaces that with a link:

- **Seller** (a phone, shared through WhatsApp): signs in with a PIN, makes a link (fixed or buyer-chosen amount, a 40-character
  description, optional quantity and expiry, single-use or multi-use), shares it, and sees what came in, what failed and what needs
  attention. The owner can export a CSV and close the day.
- **Buyer** (a phone, inside WhatsApp's in-app browser): sees who is asking, for what and how much, enters their own number and
  approves the prompt on their phone. They get a receipt page with a verify code.
- **Anyone** can enter a verify code and learn whether it is a genuine paid link, without seeing the buyer's number.

## What is real and what is simulated

| Real                                                                                                                                                          | Simulated                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| The Worker, the database, the idempotency, the single-use claim, the receipts and their signatures, the audit log, the day close, the limits, the PIN sign-in | In mock mode (the default) the **Daraja side**: no prompt is sent and the outcome is chosen on the buyer page ("Demo outcome") or defaults to success |
| The gateway client: the same calls, headers, polling and retries a real deployment would use, against the owner's `mpesa-gateway`                             | The seller's identity: the display name is set by whoever deploys the app and is shown as **unverified**                                              |
| Verification of a payment by the gateway (callback and STK Query) is the gateway's own; Pay Link only believes `status: succeeded`                            | Sample data: one demo seller, two demo users, made-up numbers                                                                                         |

A separate **sandbox** deployment can send a real prompt to a real Safaricom phone for a flat KES 1 test charge, behind an
acknowledgement that is never remembered. Two KES 1 sandbox payments have been completed with a PIN (the owner, on their own numbers,
through the gateway and through the Duka storefront). That is a small sample. **Whether approving a sandbox prompt debits a real wallet
has not been checked.** A real shop needs its own till or paybill and Safaricom's Daraja Go Live; none is claimed here.

## How it works

```
 Seller phone (PWA)                Buyer phone (WhatsApp in-app browser)
        |                                      |
        | /api/links, /api/dashboard ...       | /p/<link>  /api/pub/links/:id/pay  /api/pub/payments/:id
        v                                      v
 +--------------------------------------------------------------+
 |  Cloudflare Worker (Hono)   one origin: the app and /api/*   |
 |   routes -> services (money paths) -> pure domain logic      |
 |                      |                         |             |
 |            D1 (SQLite, triggers)        GatewayClient        |
 |   links, link_payments, receipts,       (retries, same key)  |
 |   reports, day_closes, audit_log               |             |
 |                      ^                         v             |
 |        Cron every minute: re-check     mpesa-gateway (mock)  |
 |        open payments, retention        secret key, server only|
 +--------------------------------------------------------------+
```

**The main flow.**

1. The buyer taps Pay. One database batch stores the payment, its gateway `Idempotency-Key` and (for a single-use link) the claim on
   the link. Only then is the gateway called.
2. The page polls `GET /api/pub/payments/:id` (about every 1.5 s, slower when nothing changes, paused when the tab is hidden). The Worker
   asks the gateway at most once a second per payment.
3. While the gateway holds a success it has not yet verified, the page says **Confirming**. It says **Paid**, and a receipt exists, only
   when the gateway says `succeeded` for a payment whose amount and reference match.
4. A payment under review is never applied. The buyer is told not to pay again; the owner decides.
5. The cron job keeps checking open payments, so the seller sees the outcome whether or not the buyer's page is open.

**What the buyer's page says** (the state follows the payment, never the other way round):

| The page says                                                                   | When                                                                                                                        |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Sending the request                                                             | The payment is stored; the gateway has not answered yet                                                                     |
| No answer yet                                                                   | The gateway gave no clear answer. We keep re-sending the same request and say "as far as we know you have not been charged" |
| Check your phone (countdown)                                                    | Prompt sent, no answer yet. The countdown is the gateway's own deadline                                                     |
| Confirming your payment                                                         | M-Pesa answered; the gateway is verifying. Never shown as Paid                                                              |
| Paid, with a receipt                                                            | Gateway `succeeded`                                                                                                         |
| You cancelled the prompt / No response in time / The payment did not go through | Gateway `cancelled`, `timed_out`, `failed`; a retry is offered                                                              |
| We could not confirm this payment                                               | Gateway `needs_review`, or no clear answer for the whole window. "Do not pay again", with a reference to show the seller    |
| This link was already paid                                                      | A second success on a single-use link (rare): reference shown for a manual reversal                                         |

## Walkthrough

<p>
  <img src="docs/screenshots/states/pay-form-light.png" width="170" alt="1. The buyer opens the link">
  <img src="docs/screenshots/states/waiting-light.png" width="170" alt="2. Check your phone, with a countdown">
  <img src="docs/screenshots/states/confirming-light.png" width="170" alt="3. Confirming your payment">
  <img src="docs/screenshots/states/paid-light.png" width="170" alt="4. Paid">
  <img src="docs/screenshots/verify-390-light.png" width="170" alt="5. The seller checks the code">
</p>

1. The seller makes a link and shares it ([share screen](docs/screenshots/share-390-light.png)). A single-use link closes after one payment.
2. The buyer opens it and sees the seller (unverified), the description and the price before anything is asked.
3. They enter their number and tap Pay. The prompt appears on their phone.
4. The page goes from **Check your phone** to **Confirming** to **Paid**. The receipt carries a verify code and a QR.
5. The seller (or anyone) enters the code on **Check a receipt** and sees a genuine paid link, with no buyer number.
6. Two buyers, one single-use link: the second is told [someone is paying right now](docs/screenshots/states/link-claimed-light.png), and after payment the link says
   [already paid](docs/screenshots/states/link-paid-light.png).
7. When something needs a person, [Today](docs/screenshots/today-390-light.png) lists it with a plain next step, and the owner
   [decides](docs/screenshots/states/payment-needs-review-light.png), with a note, under their name.

Every screen at nine widths (320 to 1920 px), light and dark, is in [`docs/screenshots/`](docs/screenshots/MANIFEST.txt);
the states are in [`docs/screenshots/states/`](docs/screenshots/states/). The written review is [`docs/UX-REVIEW.md`](docs/UX-REVIEW.md).

## Run it locally

Node 22 or newer. Nothing leaves your machine: the payment service is a local stand-in.

```bash
npm ci
npm run stub       # terminal 1: the gateway stand-in on http://127.0.0.1:8788
npm run dev        # terminal 2: builds the app, applies migrations and the seed to a local D1, serves http://localhost:8790
```

Open `http://localhost:8790`. Sign in as **Wanjiru** (owner, PIN `246810`) or **Kamau** (assistant, PIN `135792`): the demo PINs are shown on
the sign-in screen, in demo mode only. Add the sample links from Today or Links, open a link's buyer page in a second tab and pay. In demo mode, Today has **Reset demo data** (owner only, with a confirm step).
`npm run dev` creates `.dev.vars` from `.dev.vars.example` (fake values only) the first time.

## Tests

```bash
npm run check        # lint, format check, typecheck, unit tests, integration tests
npm run coverage     # unit tests with coverage; fails under 90 % lines or branches
npm run build        # builds the app and dry-runs the Worker bundle (no secrets needed)
npm run test:e2e     # browser flows, accessibility (axe), security headers, keyboard, PWA (needs a Chromium)
npm run screenshots  # every screen at nine widths, light and dark, plus the states (starts its own local servers)
npm run measure      # lab performance on the mobile profile
npm run contrast     # computes contrast for every colour pair in both themes
npm run audit:deps   # npm audit and licences of production dependencies
npm run measure:pin  # PBKDF2 timings behind the PIN iteration count
```

At the release commit: **174 unit tests** (pure domain logic, plain Node, property tests with fast-check) with **100 % of lines,
statements and functions and 97.7 % of branches** covered across `shared/` and `worker/domain/`; **152 integration tests** in the
Workers runtime against a real local D1 (the single-use race, idempotency, schema triggers, failure injection, roles, limits,
retention); **20 end-to-end tests** in Chromium (plus the core flows in Firefox and WebKit in CI); 84 axe audits. Integration tests
were not measured for coverage. CI never calls a live gateway: the gateway is an in-memory stub in tests and a local server in e2e runs.

The single-use race is the test I would look at first: [`test/single-use.test.ts`](test/single-use.test.ts). With the "counted" guard removed
from the SQL, three of those tests fail and the database's unique index raises (recorded in [`docs/ACCEPTANCE.md`](docs/ACCEPTANCE.md)).

## What is verified, and what is not

| Claim                                                                                     | Evidence                                                                                                       | Status                                                                                       |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| A single-use link cannot be paid twice, including by two buyers at once                   | `test/single-use.test.ts`, `test/schema.test.ts`, e2e                                                          | Verified                                                                                     |
| Payment creation is idempotent; reload and double tap send one prompt                     | `test/payments.test.ts`, `e2e/core.spec.ts`                                                                    | Verified                                                                                     |
| "Paid" and a receipt only when the gateway says `succeeded`; `needs_review` never applied | `unit/payment-state.test.ts`, `test/payments.test.ts`, `test/attention.test.ts`                                | Verified against the gateway stub and the contract in `mpesa-gateway/docs/API.md`            |
| Receipts immutable, codes unforgeable, no buyer data on verify                            | `test/receipts.test.ts`, `test/schema.test.ts`, `unit/ids.test.ts`                                             | Verified                                                                                     |
| The QR is scannable                                                                       | `unit/qr.test.ts` decodes it with jsQR at 2, 3, 4 and 8 pixels per module and after damage                     | Verified in software; **not** scanned from a screen by a phone camera                        |
| WhatsApp share link                                                                       | `e2e/core.spec.ts` checks the `wa.me` link and its message                                                     | The link is correct; **not** opened in WhatsApp                                              |
| Accessibility                                                                             | 84 axe audits at 320 and 1440 px in both themes, 0 serious or critical; keyboard-only flows; computed contrast | Verified for what automation and a keyboard walkthrough can show. **Screen readers not run** |
| Real Daraja behaviour                                                                     | Two small sandbox samples recorded in the gateway repository                                                   | **Not verified here**; the mock simulates it                                                 |
| Lighthouse scores                                                                         |                                                                                                                | **Not verified** (see `docs/ACCEPTANCE.md`)                                                  |
| Firefox, WebKit                                                                           | Core flows in CI                                                                                               | See `docs/ACCEPTANCE.md` for the CI run                                                      |
| Physical devices, real WhatsApp and Instagram in-app browsers                             |                                                                                                                | **Not verified**; owner checklist in `docs/ACCEPTANCE.md`                                    |
| Cloudflare CPU time per request                                                           |                                                                                                                | **Not measured** (a Worker cannot time itself)                                               |

## Failure modes

| What happens                                                | What the buyer sees and what the system does                                                                                                                                                 | Test                                                                           |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| The buyer's network drops mid-payment                       | The payment continues at the gateway; on return the page shows the same payment. The offline notice shows and Pay is disabled                                                                | `e2e/pwa.spec.ts`, `e2e/core.spec.ts` (reload)                                 |
| The gateway is slow                                         | "Sending the request"; polling at most once a second; the create is not duplicated                                                                                                           | `test/payments.test.ts` "polls the gateway at most about once a second"        |
| The gateway cannot be reached or answers with an error page | Stored first; "No answer yet"; the same request is re-sent with the same key (2 s, 4 s, 8 s, 15 s); after the window it needs a person and nothing is sent again                             | `test/unreachable.test.ts` (five faults, lost answer, give-up)                 |
| The callback never arrives                                  | The gateway settles the payment at its deadline (`timed_out`) and Pay Link asks it to run its own query; the buyer can retry                                                                 | `test/payments.test.ts` "a prompt nobody answers times out"                    |
| The success arrives twice                                   | One receipt: a receipt is unique per payment and the "counted" decision is made once                                                                                                         | `test/payments.test.ts` "applies the same success twice and keeps one receipt" |
| The success arrives late (after the timeout)                | The gateway reports it for review: never applied automatically; the owner decides                                                                                                            | `test/payments.test.ts` "a late success goes to review"                        |
| The buyer reloads mid-payment                               | The same payment is shown; no second prompt. If browser storage is blocked, the page cannot remember it, and paying again with the same number is refused ("already waiting for your phone") | `e2e/core.spec.ts`, `test/payments.test.ts`                                    |
| Two buyers pay one single-use link                          | One wins the claim; the other is told. If both prompts are approved anyway, the second success is not counted, gets no receipt and is flagged for a manual reversal                          | `test/single-use.test.ts`                                                      |
| The link expired, was switched off, is on hold, or is full  | A clear stop screen; nothing is asked of the buyer. A payment already open when a link expires still settles                                                                                 | `test/payments.test.ts`, `test/reports.test.ts`                                |
| Two staff act at once                                       | Decisions are applied once (`already_resolved`); the day close is one row                                                                                                                    | `test/attention.test.ts`, `test/dashboard.test.ts`                             |
| Storage is full or the database fails                       | Creating a payment is one atomic batch, so nothing is half-written; the buyer sees "Something went wrong. Try again."                                                                        | The atomic batch is tested; a full disk was **not** simulated                  |
| The device clock is wrong                                   | Times that matter come from the Worker; the countdown follows the server's clock                                                                                                             | `test/public.test.ts` "ignores times and amounts the client invents"           |
| Cookies are blocked on the seller's phone                   | The seller cannot stay signed in and is returned to the sign-in screen without a message (known gap; buyers need no cookies)                                                                 | Not tested                                                                     |

## The demo resets itself

A demo is shared: anyone who signs in as the owner sees what the last visitor did, and "Close the day" cannot be undone. So a deployment with `DEMO_MODE="true"`
goes back to its seed **every night at Nairobi midnight**, and the owner can do it at any time from Today (**Reset demo data**, behind a confirm step, recorded in the audit log).
A reset deletes every link, payment, receipt and closed day (so a closed day is open again), clears counters and lockouts, and makes the three sample links again.
The seller, the users and the audit log are kept. It is one database transaction, and a deployment that is not in demo mode refuses it.

The nightly run is **not a second cron trigger**: it is done by the every-minute job the app already has, so each Worker still uses exactly **one** Cron Trigger
(Cloudflare's free plan allows 5 per account across all Workers). Receipts, payments, links and day closes stay undeletable by trigger; the reset raises a flag that only its
own transaction sees (`migrations/0002_demo_reset.sql`, [`docs/OPERATIONS.md`](docs/OPERATIONS.md), ADR 15).
Tests: [`test/demo-reset.test.ts`](test/demo-reset.test.ts), [`e2e/demo-reset.spec.ts`](e2e/demo-reset.spec.ts).

## Limits and non-goals

- Pay Link never holds or moves money, and has **no refunds**. If a payment must be returned, the seller reverses it in M-Pesa (the
  needs-attention list names the payments where that may be needed).
- No split payments, no real seller identity checks, no SMS or email, no tax invoices.
- One seller per deployment; owner and assistant roles. English only for now; the copy is ready for Kiswahili (`web/src/strings.ts`).
- The gateway accepts up to KES 150,000 per payment with a secret key, and the seller's own limit defaults to KES 50,000. The sandbox key is capped at
  KES 100, so the sandbox environment charges a flat KES 1 and labels it as a stand-in for the link's price.
- Not legal or tax advice; confirm retention and receipts with a professional (`docs/PRODUCT.md`).

## Deploy (for the owner; the build creates nothing on Cloudflare)

The Worker serves the app and `/api/*`; D1 holds the data; a cron trigger re-checks payments every minute.

```bash
npm ci
npx wrangler login
npx wrangler d1 create pay-link                 # prints a database_id: paste it into wrangler.jsonc (d1_databases[0].database_id)
                                                # (the demo's own id is already in wrangler.jsonc; use your own)
npx wrangler d1 migrations apply DB --remote      # on an update, apply new migrations before `wrangler deploy` (docs/OPERATIONS.md)
npx wrangler d1 execute DB --remote --file seed/demo.sql     # demo seller and users (skip on a real deployment, see SETUP_TOKEN)
```

Set the secrets (each prompts for the value; generate the random ones with `openssl rand -hex 32`):

| Name                 | What it is                                                                                                                        |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `GATEWAY_SECRET_KEY` | The `mpesa-gateway` merchant **secret** key (server side only)                                                                    |
| `SESSION_SECRET`     | 32+ random characters. Signs session cookies                                                                                      |
| `PIN_PEPPER`         | 16+ random characters. Mixed into every PIN hash; keep it out of the database                                                     |
| `DATA_SECRET`        | 32+ random characters. Keys the number hash and encrypts the short-lived number                                                   |
| `SIGNING_SECRET`     | 32+ random characters. Signs link ids, receipt ids and verify codes. Changing it makes every issued link and receipt unverifiable |
| `SETUP_TOKEN`        | Optional, 16+ characters. Lets the first owner create a seller on a deployment without the demo seed                              |

```bash
for n in GATEWAY_SECRET_KEY SESSION_SECRET PIN_PEPPER DATA_SECRET SIGNING_SECRET; do npx wrangler secret put $n; done
npm run build            # builds the app into dist/web and dry-runs the Worker bundle
npx wrangler deploy
```

Variables in `wrangler.jsonc`: `GATEWAY_URL` (`https://mpesa-gateway.victorwambua004.workers.dev`, the mock), `DEMO_MODE` (`"true"` shows the demo PINs,
the "Try this" path and the sample-links button; set it to `"false"` for anything real) and `IDLE_LOCK_SECONDS` (`180`).
The Worker needs `compatibility_flags: ["global_fetch_strictly_public"]` (already set) to call the gateway on workers.dev.

**Sandbox (real prompts), a separate Worker with its own database and secrets:**

```bash
npx wrangler d1 create pay-link-sbx             # paste the id into wrangler.jsonc (env.sandbox.d1_databases[0].database_id)
npx wrangler d1 migrations apply DB --env sandbox --remote
npx wrangler d1 execute DB --env sandbox --remote --file seed/demo.sql
for n in GATEWAY_SECRET_KEY SESSION_SECRET PIN_PEPPER DATA_SECRET SIGNING_SECRET; do npx wrangler secret put $n --env sandbox; done
npm run build && npx wrangler deploy --env sandbox
```

`GATEWAY_SECRET_KEY` for the sandbox is the key of the sandbox gateway (`https://gateway-sbx.victorwambua004.workers.dev`).

**Checks after a deploy:** `curl https://<worker>/api/health` answers `{"data":{"ok":true,...}}`; sign in with a demo PIN; add the sample links; open a link
in a second browser and pay with "Demo outcome" on its default; verify the receipt code. In the sandbox, do not submit a payment unless it is your own number.

## Roadmap

Per-link social previews; a push or SMS nudge for payments under review; reconciliation against the gateway's feed; a stronger
seller credential; expiry reminders and link templates; Kiswahili. See "What I would change" in [`docs/DECISIONS.md`](docs/DECISIONS.md).

## Licence

[MIT](LICENSE). Production dependencies: `hono`, `preact`, `uqr` (all MIT).
