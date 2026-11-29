# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- The demo resets itself nightly at Nairobi midnight, using the existing every-minute cron trigger (no second trigger), and the owner can reset it from Today
  (**Reset demo data**, with a confirm step). Both are refused outside demo mode and recorded in the audit log. Migration `0002_demo_reset.sql` (apply it before deploying).
- `docs/OPERATIONS.md`.

## [0.1.1] - 2026-11-28

### Added

- The demo is deployed at <https://pay-link.victorwambua004.workers.dev> (mock payment service).

### Changed

- A blank, whitespace-only or malformed `GATEWAY_SECRET_KEY` (the gateway accepts 8 to 200 characters with no whitespace) now shows as "not configured"
  (`/api/health`, HTTP 503) instead of failing later at the gateway; a pasted trailing newline is trimmed.

## [0.1.0] - 2026-11-28

First release. Runs against a mock payment service; no real money moves.

### Added

- Seller sign-in with a six-digit PIN (owner and assistant roles), lockout with back-off, an inactivity lock and CSRF protection.
- Payment links: fixed amount with optional quantity, or a buyer-chosen amount between a minimum and a maximum; a 40-character
  description; expiry; single-use or multi-use (with an optional limit); a private note.
- Sharing: short URL, QR code drawn in the browser, Share on WhatsApp, copy and the system share sheet.
- Buyer page: seller name (marked unverified), description and amount before asking for a number; a prompt, "Confirming" and
  "Paid" states that follow the payment service; cancelled, no response, failed, needs review and "paid twice" screens;
  reload-safe payments; a report action.
- Single-use links that cannot be paid twice, including by two buyers at once.
- Receipts with a verify code and a QR; a public Check a receipt page that shows no buyer data; delete-my-number.
- Seller figures: collected today, paid, success rate, outcomes, repeat buyers (opt-in only), needs-attention list with
  owner decisions, CSV export with masked numbers, and Close the day.
- Append-only audit log; immutable receipts and day closes enforced by database triggers.
- Installable PWA with an offline shell and a "new version is ready" bar; light and dark themes; print stylesheet for receipts.
- A separate `sandbox` Wrangler environment with a flat KES 1 charge and a buyer acknowledgement.

### Known missing

- No refunds (a manual process is described in `docs/PRODUCT.md`), no split payments, no real seller identity checks, no real SMS.
- Expiry reminders and link templates are not built.
- Kiswahili is not translated; the copy is ready for it (`web/src/strings.ts`).
- Lighthouse, screen readers and physical devices have not been run by the builder (see `docs/ACCEPTANCE.md`).
