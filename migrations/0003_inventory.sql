-- Stock counts per product (flavor + size + options), and a history of every change.
CREATE TABLE IF NOT EXISTS inventory (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  flavor     TEXT    NOT NULL,
  size       TEXT    NOT NULL CHECK (size IN ('regular', 'large')),
  mods       TEXT    NOT NULL DEFAULT '',   -- same text as order items, e.g. "Ghost Pepper 7/10"
  qty        INTEGER NOT NULL DEFAULT 0 CHECK (qty >= 0),
  updated_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (flavor, size, mods)
);

CREATE TABLE IF NOT EXISTS inventory_log (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  inventory_id INTEGER NOT NULL,
  label        TEXT    NOT NULL,            -- "Teriyaki · Mega · Ghost Pepper 7/10" (kept if the row is deleted)
  change       INTEGER NOT NULL,            -- +added / -removed
  qty_after    INTEGER NOT NULL,
  reason       TEXT    NOT NULL,
  order_number TEXT
);
CREATE INDEX IF NOT EXISTS idx_inventory_log_created ON inventory_log (created_at DESC);

-- What was taken from stock when an order was Completed: JSON [{id, qty}], so it's never taken twice
-- and can be put back if the order is moved out of Completed.
ALTER TABLE orders ADD COLUMN stock_deducted TEXT;
