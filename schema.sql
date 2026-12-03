-- GLOWZ Jerky orders database (Cloudflare D1 / SQLite)
-- Apply with: npm run db:init:local  (or db:init:remote once deployed)
-- This file already includes migrations/0002. For a new database run it, then migrations/0003 onward.

CREATE TABLE IF NOT EXISTS orders (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  order_number  TEXT    NOT NULL UNIQUE,
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  status        TEXT    NOT NULL DEFAULT 'New'
                CHECK (status IN ('New', 'Preparing', 'Ready', 'Completed', 'Canceled')),

  customer_name TEXT    NOT NULL,
  contact       TEXT    NOT NULL,          -- "phone · email" (kept for older rows)
  email         TEXT,
  phone         TEXT,
  address       TEXT,
  fulfillment   TEXT    NOT NULL CHECK (fulfillment IN ('pickup', 'delivery', 'shipping')),
  payment       TEXT    NOT NULL,
  member        INTEGER NOT NULL DEFAULT 0,

  items         TEXT    NOT NULL,          -- JSON: [{flavor, size, mods, qty, ready, price}]
  bags          INTEGER NOT NULL,          -- physical bags
  bag_credits   INTEGER NOT NULL,          -- 4.5 oz equivalents (Mega = 3)
  subtotal      REAL    NOT NULL,
  discount      REAL    NOT NULL DEFAULT 0,
  promo         TEXT,
  tip           REAL    NOT NULL DEFAULT 0,
  total         REAL    NOT NULL,
  shipping_note TEXT,                      -- "Free", "TBD", "Quoted"

  owner_notes   TEXT
);

CREATE INDEX IF NOT EXISTS idx_orders_created ON orders (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status  ON orders (status);
