# Threat model

STRIDE-lite, written before the code and updated with the test or file that proves each mitigation. Method: list
what is worth protecting, who might attack it, how, what stops them, and what is left over.

## Assets

| Asset                     | Why it matters                                                                  |
| ------------------------- | ------------------------------------------------------------------------------- |
| The truth of "paid"       | A receipt or a Paid screen that is wrong makes a seller ship goods for nothing. |
| The amount on a link      | A changed amount is a direct loss.                                              |
| Single-use promise        | One link, one sale. A second success on it means someone paid for nothing.      |
| Receipts and verify codes | They are the answer to fake screenshots. A forged one defeats the product.      |
| Buyer phone numbers       | Personal data under the Data Protection Act, 2019.                              |
| Seller PINs and sessions  | They create links and read figures.                                             |
| Audit log                 | The record that lets a person reconstruct what happened.                        |
| Gateway secret key        | Lets an attacker create payments in the owner's name.                           |

## Actors

- **Anonymous buyer or visitor** (no account). Can open links, create payments, report links, verify receipts.
- **Hostile buyer.** Wants to pay less, get a receipt without paying, pay a single-use link twice or probe for data.
- **Hostile seller or impersonator.** Makes a link that pretends to be someone else, or a lookalike QR.
- **Competitor or griefer.** Wants to take a seller's links offline (mass reports) or exhaust their rate limits.
- **Network attacker or a leaked gateway reply.** Can replay or reorder requests, or send a forged callback.
- **Curious or careless insider** (an assistant with a PIN). Wants figures they should not see or to mark money received.
- **Lost or shared phone.** Anyone holding an unlocked seller phone.

## Abuse cases and mitigations

Status column: **Met** means a test or file named in the last column proves it; **Residual** means a risk remains
and is described in the next section.

| #   | Abuse case                                                       | Mitigation                                                                                                                                                                                                                               | Status   | Evidence                                                                               |
| --- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------- |
| T1  | Replayed gateway status (the same success applied twice)         | Applying a gateway answer is idempotent: a receipt is inserted once per payment (`UNIQUE(payment_id)`), the counted success is set only on the first transition                                                                          | Met      | `test/payments.test.ts` "applies the same success twice and keeps one receipt"         |
| T2  | Double submit (double tap, reload, retried request)              | The client's `checkout_key` is unique per link; the payment row and the gateway `Idempotency-Key` are stored before the gateway is called; the same key returns the same payment                                                         | Met      | `test/payments.test.ts` "double submit", "same key different body is refused"          |
| T3  | Two buyers pay a single-use link at once                         | A claim on the link is taken with one conditional `UPDATE`; the loser gets "being paid by someone else"; the database also has a partial unique index so a second counted success is impossible                                          | Met      | `test/single-use.test.ts` (parallel creates; parallel settles; unique index)           |
| T4  | A late success arrives after a single-use link was claimed again | The extra success is stored as `counted = 0` with the flag `paid_twice`, gets no receipt and appears in needs-attention for a manual reversal                                                                                            | Met      | `test/single-use.test.ts` "a late second success is not counted and is flagged"        |
| T5  | Tampered amount (buyer edits the request)                        | Fixed links ignore any amount from the client; open links accept a whole-shilling amount between the seller's minimum and maximum, checked on the server; the charge sent to the gateway is read from the stored row                     | Met      | `test/links.test.ts`, `test/payments.test.ts` "amount cannot be changed by the client" |
| T6  | The gateway reports a different amount than we asked for         | The payment is moved to `needs_review` with `amount_mismatch` and never to succeeded                                                                                                                                                     | Met      | `test/payments.test.ts` "amount mismatch goes to review"                               |
| T7  | Forged or edited receipt (screenshot)                            | Anyone can verify a code against the server; the code is an HMAC over the receipt fields with a secret key; a receipt row cannot be updated or deleted (triggers)                                                                        | Met      | `test/receipts.test.ts`                                                                |
| T8  | Guessing verify codes or link ids                                | Link ids are 80 random bits plus a 20-bit HMAC tag checked before any database read; codes are 50 bits of HMAC output; verify, link and receipt lookups are rate limited; "not found" never says how close a guess was                   | Met      | `test/ids.test.ts`, `test/receipts.test.ts` "rate limits verification"                 |
| T9  | Enumeration of payments or receipts                              | Payment and receipt ids are 96 random bits; responses for unknown ids are identical; the public payment view shows only a masked number                                                                                                  | Met      | `test/public.test.ts`                                                                  |
| T10 | Rate-limit evasion by rotating numbers or addresses              | Limits at three levels (per link, per number hash, per address hash) plus the gateway's own limits; a limit on one level is not lifted by changing another                                                                               | Met      | `test/ratelimit.test.ts`                                                               |
| T11 | Brute-forcing a seller PIN                                       | Per-user lockout with doubling back-off, per-address failure limit, PBKDF2 over a peppered HMAC (pepper is a Worker secret); lockout on the lock screen ends the session                                                                 | Met      | `test/auth.test.ts`                                                                    |
| T12 | CSRF on seller actions                                           | Cookie is `SameSite=Strict`; state-changing calls need a double-submit token checked against a hash stored with the session; cross-origin `Origin` headers are refused                                                                   | Met      | `test/auth.test.ts` "csrf"                                                             |
| T13 | An assistant does what only the owner may                        | Roles are checked on the server for every action; export, day close, resolving needs-review and reinstating reported links are owner only                                                                                                | Met      | `test/roles.test.ts`                                                                   |
| T14 | Insider marks money as received to inflate figures               | The "money received" resolution is recorded as hand-entered, with a note, in a separate figure that is never part of verified totals, and is audit-logged with the actor                                                                 | Met      | `test/attention.test.ts`                                                               |
| T15 | Impersonation: a link that claims to be another seller           | The display name is set by the deployment owner, not typed by link creators, and shown as "unverified seller"; links carry no free-text seller name; the 40-character description cannot contain URLs                                    | Met      | `test/links.test.ts` "description rejects links"                                       |
| T16 | Griefing: mass reports take a seller's links offline             | A link is held after reports from three distinct addresses; the owner sees the reports and can reinstate with one action; each address can report five times an hour                                                                     | Residual | `test/reports.test.ts`; see residual R3                                                |
| T17 | Stored XSS through description, internal reference, report note  | All output goes through Preact text nodes (no HTML injection); CSP forbids inline scripts; CSV cells that start with `=`, `+`, `-`, `@` are prefixed with an apostrophe                                                                  | Met      | `test/csv.test.ts`, CSP header check in `e2e/security.spec.ts`                         |
| T18 | A leaked or exposed gateway secret                               | The key is a Worker secret, never in the repo, config, logs or responses; the browser never calls the gateway                                                                                                                            | Met      | secret-scan CI job, `test/logging.test.ts`                                             |
| T19 | Replayed, forged or reordered gateway callbacks                  | Pay Link does not receive callbacks. It polls the gateway with a secret key over TLS and uses `payment.status` as truth, so a forged callback cannot reach it; the gateway verifies callbacks with an STK Query before reporting success | Met      | `test/payments.test.ts` "never shows paid before the gateway says succeeded"           |
| T20 | Gateway unreachable or slow causes a charge nobody knows about   | The create is re-sent with the same key and back-off; after the window the payment is `needs_review` ("unknown"), never "failed"; nothing is re-sent after that                                                                          | Met      | `test/unreachable.test.ts`                                                             |
| T21 | A buyer reloads or closes the tab mid-payment                    | The payment id is kept in the URL and storage; the cron job keeps checking open payments; the seller sees the outcome whether or not the buyer's page is open                                                                            | Met      | `test/payments.test.ts` "cron settles a payment nobody is watching"                    |
| T22 | Wrong clock on the device                                        | Every time that matters (expiry, claim, day boundary) is the Worker's clock; the device clock is only used to draw a countdown from server-supplied times                                                                                | Met      | `test/time.test.ts`                                                                    |
| T23 | Open redirect or fetch of a user-supplied URL                    | There is no redirect parameter and no server-side fetch of a user-supplied URL; the gateway host is fixed in config                                                                                                                      | Met      | code review; `grep` in CI is not needed because no such code path exists               |
| T24 | Data kept longer than needed                                     | Cron deletes full numbers after two hours, clears number hashes after 24 hours (unless opted in), deletes payment records after 13 months; the buyer can delete their number from the receipt                                            | Met      | `test/retention.test.ts`                                                               |
| T25 | Clickjacking and content sniffing                                | `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, strict `Referrer-Policy`, `Permissions-Policy`                                                                                                                              | Met      | `e2e/security.spec.ts`                                                                 |
| T26 | The sandbox environment used by mistake                          | The sandbox Worker is a separate deployment with a banner, a flat KES 1 charge, a buyer acknowledgement that is never remembered and is also required by the server                                                                      | Met      | `test/sandbox.test.ts`                                                                 |

## Trust boundaries

1. Buyer browser to Worker: untrusted input. Everything is validated on the server.
2. Seller browser to Worker: authenticated by a signed session cookie plus CSRF token.
3. Worker to gateway: TLS, `Authorization: Bearer <secret key>`, fixed host. The gateway's answers are validated for
   shape before use.
4. Worker to D1: parameterised statements only.

## Residual risks (stated, not fixed)

- **R1. Lookalike or swapped QR.** Anyone can print their own QR over a seller's poster. An id's HMAC tag stops forged
  ids, but cannot stop a real link being copied into a different place. The buyer page shows the seller name and
  amount, and the seller sees every payment in the dashboard.
- **R2. Six-digit PINs.** A leaked database cannot be used to test PINs without the pepper, and online guessing is
  slowed by lockout, but a six-digit space is small. A passkey or longer passphrase is on the roadmap.
- **R3. Report-based griefing.** Three addresses can hold a link. The owner can reinstate it, and the cost to the
  seller is a short outage, but it is real. A proof-of-work or account requirement would be needed to stop it.
- **R4. A second success on a single-use link cannot be prevented, only detected.** Once a buyer approves a prompt the
  money has moved at M-Pesa. The claim makes this rare (two buyers must both approve prompts), and the extra payment
  is flagged for a manual reversal. Pay Link has no refund call.
- **R5. Mock gateway.** In mock mode the Daraja side is simulated. Real M-Pesa behaviour (timing, callbacks that never
  arrive) has been observed only in two small sandbox samples.
- **R6. Lost phone with an unlocked session.** The inactivity lock (3 minutes by default) and the 12-hour session limit
  bound this; a thief within the window can create links but cannot change the seller's till.
- **R7. No monitoring or alerting.** Cloudflare observability logs are on; nobody is paged.

## OWASP ASVS Level 1 checklist

Filled in at the end of the build with the file or test that proves each item. See the section "ASVS L1" below.

<!-- ASVS table is appended once the tests exist. -->
