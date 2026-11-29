# Operations

For whoever deploys and looks after a Pay Link Worker. The first-time deploy steps and the secret names are in the README
("Deploy"); this file is what to do after that. Nothing here has been run against a production shop: the only deployment is the
demo, which uses a mock payment service.

## What runs where

| Piece           | Where                                                                                       | Notes                                             |
| --------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| App and API     | One Cloudflare Worker, `pay-link` (and `pay-link-sbx` for the sandbox)                      | Serves the built app from `dist/web` and `/api/*` |
| Data            | One D1 database per Worker (`pay-link`, `pay-link-sbx`)                                     | Numbered migrations in `migrations/`              |
| Payment service | `mpesa-gateway` (mock) or the sandbox gateway, called server-side with `GATEWAY_SECRET_KEY` | Not part of this repository                       |
| Scheduled work  | One Cron Trigger per Worker, every minute                                                   | See "Cron"                                        |

## Updating a deployment

Order matters when a release adds a migration. The Worker code of a release assumes its migrations have been applied.

```bash
git pull && npm ci
npx wrangler d1 migrations apply DB --remote        # first: add the tables and triggers the new code expects
npm run build                                        # builds the app and dry-runs the Worker bundle
npx wrangler deploy                                  # then: the new code
curl https://<worker>/api/health                     # expect {"data":{"ok":true,"db":true,"configured":true}}
```

For the sandbox add `--env sandbox` to the migration and deploy commands. A migration is never edited after release: the next change is the next file.
The release after 0.1.1 adds `0002_demo_reset.sql` (the demo reset, below). It replaces four delete triggers and adds one table, so apply it before deploying that release.

To go back to an earlier build: `npx wrangler rollback` (Worker code only; a migration is not undone, and the old code keeps working against the newer schema).

## Secrets and variables

| Name                 | Kind             | If it is wrong or changes                                                                                                                                                                                                                                                                       |
| -------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GATEWAY_SECRET_KEY` | secret           | Must be 8 to 200 characters with no spaces or line breaks, and a key the gateway knows. A blank or malformed value makes `/api/health` report `"configured": false` and every call return 503 `not_configured`. A key the gateway does not know makes payments fail with `gateway_unauthorized` |
| `SESSION_SECRET`     | secret           | Changing it signs everyone out                                                                                                                                                                                                                                                                  |
| `PIN_PEPPER`         | secret           | **Changing it makes every PIN stop working** (the pepper is part of every hash). Do not rotate without re-issuing PINs                                                                                                                                                                          |
| `DATA_SECRET`        | secret           | Changing it breaks the number hash (single-use claims and per-number limits restart) and any short-lived encrypted number (a payment that is mid-retry would fail to resend)                                                                                                                    |
| `SIGNING_SECRET`     | secret           | **Changing it makes every issued link, receipt and verify code unverifiable.** Treat it as permanent                                                                                                                                                                                            |
| `SETUP_TOKEN`        | secret, optional | Only for creating the first seller on a deployment without the demo seed                                                                                                                                                                                                                        |
| `GATEWAY_URL`        | variable         | The gateway's address. The Worker decides mock, sandbox or unknown from the host name alone                                                                                                                                                                                                     |
| `DEMO_MODE`          | variable         | `"true"` shows the demo PINs, the Try this path and the sample-links and reset controls, and allows demo scenarios against the mock. **Set `"false"` for anything real**                                                                                                                        |
| `IDLE_LOCK_SECONDS`  | variable         | Inactivity lock for the seller app (30 to 3600, default 180)                                                                                                                                                                                                                                    |

Set a secret without it appearing on screen or in history: `openssl rand -hex 32 | npx wrangler secret put SESSION_SECRET`.
Cloudflare never shows a secret's value again, so keep the gateway key where you keep your other keys.

## Cron

Each Worker has **one** Cron Trigger, `* * * * *` (every minute), declared in `wrangler.jsonc`. Every run:

1. **Demo only:** if the stored Nairobi day is not today, reset the demo (below). The first run on a deployment that has never been seen records
   today and deletes nothing.
2. Re-check up to 25 payments that are still open and up to 10 that timed out in the last 30 minutes, so a payment settles whether or not the
   buyer's page is open (the free plan allows 50 subrequests per run).
3. Apply the retention rules: encrypted numbers after 2 hours, number hashes after 24 hours unless opted in, every trace of a number after 13 months,
   lapsed single-use claims, old counters and sessions.

**Cron triggers used by this repository: 1 per Worker, that is 1 for `pay-link` and 1 more only if the `sandbox` environment is deployed.** The
nightly reset reuses the every-minute trigger and adds none. Cloudflare's free plan allows 5 Cron Triggers per account, counted across all Workers on the
account, so the room that is left depends on the other Workers there (for example KioskPay and the gateways each use some). Check the account's total before
deploying the sandbox.

If the trigger is switched off, nothing else breaks: payments are still followed while a buyer's page polls, but a payment nobody is watching will not
settle, and retention and the nightly reset stop.

## The demo reset

Only when `DEMO_MODE` is `"true"`; on any other deployment both ways below are refused.

- **Nightly.** The first cron run after Nairobi midnight (21:00 UTC) resets the demo, once per Nairobi day. If a run is missed the next one does it.
- **On request.** The owner's Today screen has **Reset demo data** (owner only, behind a confirm step). The API is `POST /api/demo/reset` with `{"confirm": true}`.

A reset deletes every link, payment, receipt, report and closed day, clears the rate-limit counters and PIN lockouts, restores the seller's name and limit,
and makes the three sample links again. It keeps the seller, the users and their PINs, the sessions and the audit log, and adds an audit entry
(`demo_reset`, with who or "nightly", and how many rows were removed). It is one database transaction: if anything fails, nothing is deleted.

Why a reset is possible at all: receipts, payments, links and day closes cannot be deleted (database triggers). The reset raises a flag in the
`demo_state` table for the length of its one transaction, and only the deletes in that transaction see it. The flag is 0 at rest
(`test/demo-reset.test.ts`).

**Not a demo? Never set `DEMO_MODE` to `"true"`.** It would offer visitors a way to erase records.

## Health, logs and backups

- `GET /api/health` answers 200 with `"ok": true` only if the database answers and every required setting is present; 503 otherwise, with
  `"configured": false` when a setting is missing or malformed. It names no setting and reveals no value.
- Logs: Workers observability is on. `npx wrangler tail` shows requests and errors live. Logs never contain numbers, PINs or keys (`test/unreachable.test.ts`).
  The warning `gateway unavailable <method> <path> <reason>` means the payment service gave no clear answer.
- Backups: D1 keeps point-in-time history (`npx wrangler d1 time-travel info DB`, `... restore DB --timestamp=...`). Restoring brings back records
  that retention had cleared, so apply the retention rules again afterwards (the next cron run does).
- Nobody is paged. There is no alerting or uptime monitor.

## When something goes wrong

| Symptom                                                                         | What it means                                                             | What to do                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every API call returns 503 `not_configured`                                     | A secret is missing or malformed                                          | `/api/health` says `configured: false`; set the secret again (see the table above)                                                                                                                          |
| Payments fail at once with `gateway_unauthorized`                               | The gateway does not know `GATEWAY_SECRET_KEY`                            | Set a key the gateway accepts; do not reuse a key from another service                                                                                                                                      |
| Payments sit in "No answer yet", then "needs review" with `gateway_unreachable` | The payment service could not be reached for the whole window             | Check the gateway's health. Each payment under review is on the owner's needs-attention list: check M-Pesa for the money, then decide (received or not received). The single-use link stays held until then |
| A payment is under review for another reason                                    | The gateway reported it for review (late success, mismatch)               | Same: the owner checks M-Pesa and decides                                                                                                                                                                   |
| "Paid twice" on a single-use link                                               | Two buyers both approved a prompt                                         | Reverse the extra payment in M-Pesa, then mark it dealt with. Pay Link has no refund call                                                                                                                   |
| A link is on hold                                                               | Three different addresses reported it                                     | The owner reads the reports under Links and reinstates it, or leaves it off                                                                                                                                 |
| The owner is locked out                                                         | Five wrong PINs lock a user for 30 seconds, doubling each time to an hour | Wait. An operator can clear `failed_count` and `locked_until` for the user in D1. There is no PIN-reset flow yet                                                                                            |
| A day was closed by mistake                                                     | A close is permanent on a real deployment                                 | Nothing reopens it. On a demo, a reset clears it                                                                                                                                                            |
