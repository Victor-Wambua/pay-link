-- Pay Link schema. All money is whole KES integers; all times are UTC epoch milliseconds.
-- `day` columns are Africa/Nairobi calendar dates (YYYY-MM-DD).
-- Invariants that the database itself enforces (tests in test/schema.test.ts):
--   * a payment's amount, link and phone-free identity never change after insert;
--   * a succeeded payment never leaves `succeeded`, and `counted` never goes from 1 to 0;
--   * a single-use link has at most one counted success (partial unique index);
--   * a receipt exists only for a counted, succeeded payment of the same amount, and is immutable;
--   * the audit log, receipts and day closes cannot be updated or deleted.

CREATE TABLE sellers (
  id TEXT PRIMARY KEY,
  -- Set by whoever deploys this app. Link creators cannot type a seller name (anti-impersonation).
  display_name TEXT NOT NULL CHECK (length(display_name) BETWEEN 2 AND 40),
  max_link_kes INTEGER NOT NULL DEFAULT 50000 CHECK (max_link_kes BETWEEN 1 AND 150000),
  created_at INTEGER NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  seller_id TEXT NOT NULL REFERENCES sellers(id),
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'assistant')),
  -- PBKDF2-SHA256 over HMAC(PIN_PEPPER, pin). NULL means no PIN set yet (demo seed: set on first login).
  pin_hash TEXT,
  pin_salt TEXT,
  pin_iterations INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  failed_count INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (seller_id, name)
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  csrf_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_active_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX sessions_user ON sessions(user_id);

-- Sliding-window counters (logins per address, link and payment creation, verification, reports).
CREATE TABLE rate_events (
  bucket TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX rate_events_bucket ON rate_events(bucket, at);

CREATE TABLE links (
  -- Signed id used in the public URL (80 random bits plus a 20-bit HMAC tag, see worker/domain/ids.ts).
  id TEXT PRIMARY KEY,
  seller_id TEXT NOT NULL REFERENCES sellers(id),
  created_by TEXT NOT NULL REFERENCES users(id),
  description TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 40),
  -- Seen only by the seller.
  internal_ref TEXT CHECK (internal_ref IS NULL OR length(internal_ref) BETWEEN 1 AND 32),
  amount_mode TEXT NOT NULL CHECK (amount_mode IN ('fixed', 'open')),
  unit_amount INTEGER CHECK (unit_amount IS NULL OR unit_amount BETWEEN 1 AND 150000),
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 99),
  min_amount INTEGER CHECK (min_amount IS NULL OR min_amount BETWEEN 1 AND 150000),
  max_amount INTEGER CHECK (max_amount IS NULL OR max_amount BETWEEN 1 AND 150000),
  use_mode TEXT NOT NULL CHECK (use_mode IN ('single', 'multi')),
  -- Multi-use only: stop accepting after this many counted payments. NULL = no limit.
  max_uses INTEGER CHECK (max_uses IS NULL OR max_uses BETWEEN 2 AND 1000),
  expires_at INTEGER,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'held')),
  -- Single-use claim: the payment attempt that currently has the right to pay this link.
  claim_payment_id TEXT,
  claim_phone_hash TEXT,
  claim_until INTEGER,
  -- Single-use link consumed: by a counted success or by a seller-confirmed receipt of money.
  settled INTEGER NOT NULL DEFAULT 0 CHECK (settled IN (0, 1)),
  -- Counted successes (a succeeded payment that took a place under the link's limits).
  paid_count INTEGER NOT NULL DEFAULT 0 CHECK (paid_count >= 0),
  client_key TEXT NOT NULL,
  day TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (
    (amount_mode = 'fixed' AND unit_amount IS NOT NULL AND min_amount IS NULL AND max_amount IS NULL)
    OR (amount_mode = 'open' AND unit_amount IS NULL AND min_amount IS NOT NULL AND max_amount IS NOT NULL
        AND min_amount <= max_amount AND quantity = 1)
  ),
  CHECK (use_mode = 'multi' OR max_uses IS NULL),
  UNIQUE (seller_id, client_key)
);
CREATE INDEX links_seller ON links(seller_id, created_at);

-- A link's price terms cannot be edited after creation (a buyer must pay what the buyer was shown).
CREATE TRIGGER links_terms_frozen BEFORE UPDATE ON links
WHEN NEW.seller_id IS NOT OLD.seller_id
  OR NEW.description IS NOT OLD.description
  OR NEW.amount_mode IS NOT OLD.amount_mode
  OR NEW.unit_amount IS NOT OLD.unit_amount
  OR NEW.quantity IS NOT OLD.quantity
  OR NEW.min_amount IS NOT OLD.min_amount
  OR NEW.max_amount IS NOT OLD.max_amount
  OR NEW.use_mode IS NOT OLD.use_mode
  OR NEW.max_uses IS NOT OLD.max_uses
  OR NEW.expires_at IS NOT OLD.expires_at
BEGIN
  SELECT RAISE(ABORT, 'a link''s terms cannot be changed');
END;

CREATE TRIGGER links_no_delete BEFORE DELETE ON links
BEGIN
  SELECT RAISE(ABORT, 'links cannot be deleted');
END;

-- One row per buyer attempt: one gateway payment per row.
CREATE TABLE link_payments (
  -- Unguessable (96 random bits): it is the buyer's capability to read this payment.
  id TEXT PRIMARY KEY,
  link_id TEXT NOT NULL REFERENCES links(id),
  seller_id TEXT NOT NULL REFERENCES sellers(id),
  -- Sent to the gateway as `reference` (12 characters: Safaricom shows 12).
  reference TEXT NOT NULL UNIQUE,
  -- The buyer page's idempotency key for this attempt (persisted before any gateway call).
  checkout_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  -- The gateway Idempotency-Key, persisted before the gateway is called.
  idempotency_key TEXT NOT NULL UNIQUE,
  -- What the gateway is asked to charge. In the sandbox environment this is a flat KES 1.
  amount INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 150000),
  -- The price shown on the link for this attempt (differs from `amount` only in the sandbox environment).
  list_amount INTEGER NOT NULL CHECK (list_amount BETWEEN 1 AND 150000),
  description TEXT NOT NULL,
  single_use INTEGER NOT NULL CHECK (single_use IN (0, 1)),
  -- Phone data: keyed hash (cleared after 24 h unless the buyer opted in), masked copy, short-lived encrypted copy.
  phone_hash TEXT,
  phone_masked TEXT,
  phone_enc TEXT,
  buyer_opt_in INTEGER NOT NULL DEFAULT 0 CHECK (buyer_opt_in IN (0, 1)),
  -- Mock-mode scenario (demo only), kept so a re-send after an unknown outcome is byte-for-byte the same.
  scenario TEXT,
  status TEXT NOT NULL CHECK (status IN
    ('requesting', 'pending', 'succeeded', 'failed', 'cancelled', 'timed_out', 'needs_review')),
  -- Set while the gateway holds a success callback it has not yet verified with an STK Query.
  confirming INTEGER NOT NULL DEFAULT 0 CHECK (confirming IN (0, 1)),
  reason TEXT,
  result_desc TEXT,
  flags TEXT NOT NULL DEFAULT '[]',
  gateway_payment_id TEXT,
  -- Only ever set from a verified (succeeded) gateway payment.
  mpesa_receipt TEXT,
  -- 1 when this success took a place under the link's limits. A second success on a single-use link is 0.
  counted INTEGER NOT NULL DEFAULT 0 CHECK (counted IN (0, 1) AND (counted = 0 OR status = 'succeeded')),
  -- A person's decision on a payment that needed one.
  resolution TEXT CHECK (resolution IN ('received', 'not_received', 'acknowledged')),
  resolution_note TEXT,
  resolved_by TEXT REFERENCES users(id),
  resolved_at INTEGER,
  expires_at INTEGER,
  last_checked_at INTEGER NOT NULL DEFAULT 0,
  send_failures INTEGER NOT NULL DEFAULT 0,
  -- Optimistic concurrency, and the token of the writer that last applied a gateway answer.
  version INTEGER NOT NULL DEFAULT 1,
  apply_token TEXT,
  day TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  settled_at INTEGER,
  UNIQUE (link_id, checkout_key)
);
CREATE INDEX payments_seller_day ON link_payments(seller_id, day);
CREATE INDEX payments_status ON link_payments(status, last_checked_at);
CREATE INDEX payments_link ON link_payments(link_id, created_at);

-- A single-use link can have at most one counted success, whatever the application code does.
CREATE UNIQUE INDEX one_counted_success_per_single_use_link ON link_payments(link_id)
  WHERE counted = 1 AND single_use = 1;

CREATE TRIGGER payments_identity_frozen BEFORE UPDATE ON link_payments
WHEN NEW.link_id IS NOT OLD.link_id
  OR NEW.seller_id IS NOT OLD.seller_id
  OR NEW.amount IS NOT OLD.amount
  OR NEW.list_amount IS NOT OLD.list_amount
  OR NEW.reference IS NOT OLD.reference
  OR NEW.checkout_key IS NOT OLD.checkout_key
  OR NEW.idempotency_key IS NOT OLD.idempotency_key
  OR NEW.single_use IS NOT OLD.single_use
  OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'a payment''s identity and amount cannot be changed');
END;

CREATE TRIGGER payments_success_is_final BEFORE UPDATE ON link_payments
WHEN OLD.status = 'succeeded' AND (NEW.status IS NOT 'succeeded' OR NEW.counted < OLD.counted OR NEW.mpesa_receipt IS NOT OLD.mpesa_receipt)
BEGIN
  SELECT RAISE(ABORT, 'a succeeded payment is final');
END;

-- Payment rows are money records. Retention clears personal data (phone hash, masked copy, encrypted copy) but never
-- deletes the row.
CREATE TRIGGER payments_no_delete BEFORE DELETE ON link_payments
BEGIN
  SELECT RAISE(ABORT, 'payments cannot be deleted');
END;

-- A receipt is the proof of payment. It exists only for a counted, succeeded payment, and never changes.
CREATE TABLE receipts (
  -- Signed id used in the public URL.
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL UNIQUE REFERENCES link_payments(id),
  link_id TEXT NOT NULL REFERENCES links(id),
  seller_id TEXT NOT NULL REFERENCES sellers(id),
  -- The verify code (50 bits of an HMAC), unique and looked up by anyone who holds it.
  code TEXT NOT NULL UNIQUE,
  seller_name TEXT NOT NULL,
  description TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 150000),
  mpesa_receipt TEXT NOT NULL,
  paid_at INTEGER NOT NULL,
  day TEXT NOT NULL,
  -- Full HMAC over the fields above, recomputed on every verification.
  proof TEXT NOT NULL
);
CREATE INDEX receipts_seller_day ON receipts(seller_id, day);

CREATE TRIGGER receipts_need_counted_success BEFORE INSERT ON receipts
WHEN NOT EXISTS (
  SELECT 1 FROM link_payments p
  WHERE p.id = NEW.payment_id AND p.status = 'succeeded' AND p.counted = 1 AND p.amount = NEW.amount
    AND p.link_id = NEW.link_id AND p.seller_id = NEW.seller_id
)
BEGIN
  SELECT RAISE(ABORT, 'a receipt needs a counted succeeded payment');
END;

CREATE TRIGGER receipts_no_update BEFORE UPDATE ON receipts
BEGIN
  SELECT RAISE(ABORT, 'receipts are immutable');
END;

CREATE TRIGGER receipts_no_delete BEFORE DELETE ON receipts
BEGIN
  SELECT RAISE(ABORT, 'receipts are immutable');
END;

-- Reports of a link. One per address per link; three distinct addresses put the link on hold.
CREATE TABLE reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id TEXT NOT NULL REFERENCES links(id),
  reason TEXT NOT NULL CHECK (reason IN ('scam', 'wrong_amount', 'not_the_seller', 'other')),
  note TEXT CHECK (note IS NULL OR length(note) <= 200),
  reporter_hash TEXT NOT NULL,
  -- Set when the owner reinstates the link: reviewed reports no longer count towards a hold.
  reviewed INTEGER NOT NULL DEFAULT 0 CHECK (reviewed IN (0, 1)),
  created_at INTEGER NOT NULL,
  UNIQUE (link_id, reporter_hash)
);

-- End-of-day close. A row is a frozen summary and can never be edited or deleted.
CREATE TABLE day_closes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  seller_id TEXT NOT NULL REFERENCES sellers(id),
  day TEXT NOT NULL,
  closed_by TEXT NOT NULL REFERENCES users(id),
  closed_at INTEGER NOT NULL,
  summary TEXT NOT NULL,
  UNIQUE (seller_id, day)
);

CREATE TRIGGER day_closes_no_update BEFORE UPDATE ON day_closes
BEGIN
  SELECT RAISE(ABORT, 'a day close is frozen');
END;

CREATE TRIGGER day_closes_no_delete BEFORE DELETE ON day_closes
BEGIN
  SELECT RAISE(ABORT, 'a day close cannot be deleted');
END;

-- Append-only audit log: logins, link and payment changes, resolutions, closes. Never holds numbers, PINs or keys.
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  seller_id TEXT,
  at INTEGER NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  subject TEXT,
  detail TEXT NOT NULL DEFAULT '{}',
  ip_hash TEXT
);
CREATE INDEX audit_at ON audit_log(seller_id, at);

CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;

CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;
