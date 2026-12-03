-- Owner-editable promotions + store credit earned toward the next order.

-- Small key/value store for owner settings; "promos" holds the promotion tiers as JSON:
--   [{"min": 7, "type": "amount", "value": 25}, {"min": 3, "type": "percent", "value": 5}]
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('promos', '[{"min":7,"type":"amount","value":25},{"min":3,"type":"percent","value":5}]');

-- Every credit movement. A customer's balance = SUM(amount) for their key (email + phone digits).
--   earned: + when an order is Completed      used: - when an order is placed with credit
--   adjust: +/- entered by the owner
CREATE TABLE IF NOT EXISTS credit_ledger (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  customer_key TEXT    NOT NULL,
  email        TEXT,
  phone        TEXT,
  amount       REAL    NOT NULL,
  kind         TEXT    NOT NULL CHECK (kind IN ('earned', 'used', 'adjust')),
  order_number TEXT,
  note         TEXT
);
CREATE INDEX IF NOT EXISTS idx_credit_customer ON credit_ledger (customer_key);
-- One earned and one used entry per order at most, so status changes can't double them
CREATE UNIQUE INDEX IF NOT EXISTS ux_credit_order_kind ON credit_ledger (order_number, kind)
  WHERE order_number IS NOT NULL AND kind IN ('earned', 'used');

ALTER TABLE orders ADD COLUMN credit_earned REAL NOT NULL DEFAULT 0;  -- added to their balance when Completed
ALTER TABLE orders ADD COLUMN credit_used   REAL NOT NULL DEFAULT 0;  -- taken off this order's total
ALTER TABLE orders ADD COLUMN credit_detail TEXT;                    -- JSON groups, e.g. [{"bags":7,"label":"$25","amount":25}]
