ALTER TABLE orders ADD COLUMN payment_currency TEXT NOT NULL DEFAULT 'EUR'
  CHECK (payment_currency = 'EUR');
ALTER TABLE orders ADD COLUMN payment_total_minor INTEGER
  CHECK (payment_total_minor IS NULL OR payment_total_minor > 0);
ALTER TABLE orders ADD COLUMN callback_nonce_hash TEXT;
ALTER TABLE orders ADD COLUMN delivery_token_hash TEXT;
ALTER TABLE orders ADD COLUMN paygate_address TEXT;
ALTER TABLE orders ADD COLUMN payment_txid TEXT;
ALTER TABLE orders ADD COLUMN payment_value_coin TEXT;
ALTER TABLE orders ADD COLUMN payment_coin TEXT;
ALTER TABLE orders ADD COLUMN fulfillment_status TEXT NOT NULL DEFAULT 'awaiting_payment'
  CHECK (fulfillment_status IN ('awaiting_payment', 'ready', 'delivered', 'needs_review'));
ALTER TABLE orders ADD COLUMN expires_at TEXT;
ALTER TABLE orders ADD COLUMN delivered_at TEXT;

CREATE UNIQUE INDEX orders_callback_nonce
  ON orders (callback_nonce_hash)
  WHERE callback_nonce_hash IS NOT NULL;
CREATE UNIQUE INDEX orders_delivery_token
  ON orders (delivery_token_hash)
  WHERE delivery_token_hash IS NOT NULL;
CREATE UNIQUE INDEX orders_payment_txid
  ON orders (payment_txid)
  WHERE payment_txid IS NOT NULL;
CREATE INDEX orders_pending_expiration
  ON orders (status, expires_at);

CREATE TABLE product_stock (
  id TEXT PRIMARY KEY,
  product_slug TEXT NOT NULL REFERENCES products (slug) ON DELETE CASCADE,
  credential_ciphertext TEXT NOT NULL,
  credential_nonce TEXT NOT NULL,
  reserved_order_id TEXT REFERENCES orders (id) ON DELETE SET NULL,
  reservation_expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX product_stock_available
  ON product_stock (product_slug, reserved_order_id, reservation_expires_at);
CREATE INDEX product_stock_reserved_order
  ON product_stock (reserved_order_id);
