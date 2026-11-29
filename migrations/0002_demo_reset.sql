-- Demo reset. A demo deployment (DEMO_MODE=true) can put its data back to the seed: nightly at Nairobi midnight and on
-- the owner's request. Receipts, payments, links and day closes are otherwise undeletable by trigger, so the reset needs
-- one narrow exception: a flag that is 1 only inside the single database batch that performs the reset (the batch is one
-- transaction, so the flag is never seen as 1 by anything else, and it rolls back with the batch if the batch fails).
-- The audit log stays append-only and is never touched by a reset; the reset adds its own entry to it.

CREATE TABLE demo_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  resetting INTEGER NOT NULL DEFAULT 0 CHECK (resetting IN (0, 1)),
  -- The Nairobi calendar day of the last reset, so the nightly reset runs once per day.
  last_reset_day TEXT
);
INSERT INTO demo_state (id) VALUES (1);

DROP TRIGGER links_no_delete;
CREATE TRIGGER links_no_delete BEFORE DELETE ON links
WHEN (SELECT resetting FROM demo_state WHERE id = 1) = 0
BEGIN
  SELECT RAISE(ABORT, 'links cannot be deleted');
END;

DROP TRIGGER payments_no_delete;
CREATE TRIGGER payments_no_delete BEFORE DELETE ON link_payments
WHEN (SELECT resetting FROM demo_state WHERE id = 1) = 0
BEGIN
  SELECT RAISE(ABORT, 'payments cannot be deleted');
END;

DROP TRIGGER receipts_no_delete;
CREATE TRIGGER receipts_no_delete BEFORE DELETE ON receipts
WHEN (SELECT resetting FROM demo_state WHERE id = 1) = 0
BEGIN
  SELECT RAISE(ABORT, 'receipts are immutable');
END;

DROP TRIGGER day_closes_no_delete;
CREATE TRIGGER day_closes_no_delete BEFORE DELETE ON day_closes
WHEN (SELECT resetting FROM demo_state WHERE id = 1) = 0
BEGIN
  SELECT RAISE(ABORT, 'a day close cannot be deleted');
END;
