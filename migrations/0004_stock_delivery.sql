ALTER TABLE product_stock ADD COLUMN delivered_at TEXT;
ALTER TABLE product_stock ADD COLUMN delivery_claimed_at TEXT;

CREATE INDEX IF NOT EXISTS product_stock_delivery
  ON product_stock (reserved_order_id, delivered_at);
