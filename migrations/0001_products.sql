CREATE TABLE IF NOT EXISTS products (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('Streaming', 'Andet')),
  price_minor INTEGER NOT NULL CHECK (price_minor > 0),
  compare_at_price_minor INTEGER,
  image_key TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  details_json TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (
    compare_at_price_minor IS NULL
    OR compare_at_price_minor > price_minor
  )
);

CREATE INDEX IF NOT EXISTS products_active_sort
  ON products (active, sort_order, name);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  payment_provider TEXT NOT NULL,
  payment_reference TEXT NOT NULL,
  buyer_ref TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  total_minor INTEGER NOT NULL CHECK (total_minor > 0),
  status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'refunded', 'cancelled')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  paid_at TEXT,
  UNIQUE (payment_provider, payment_reference)
);

CREATE INDEX IF NOT EXISTS orders_paid_at_status
  ON orders (status, paid_at);

CREATE TABLE IF NOT EXISTS order_items (
  order_id TEXT NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  product_slug TEXT NOT NULL,
  product_name TEXT NOT NULL,
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor > 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_slug)
);

INSERT OR IGNORE INTO products (
  slug, name, category, price_minor, compare_at_price_minor, image_key,
  details_json, active, sort_order
) VALUES
  ('Spotify', 'Spotify Premium – Livstid [Privat konto]', 'Streaming', 3995, 24995, 'pictures/Spotify.jpg',
   '[{"title":"Hvad får du","text":"Alle nødvendige log in oplysninger, der kræves for at få adgang til din konto. (Det indebærer Kode, og Mail)"},{"title":"Garanti","text":"14 dages garanti medfølger."},{"title":"Refundering","text":"Ingen refundering tilbydes, alle køb er endelige. Læs mere på ","linkText":"vores refusionspolitik.","linkHref":"refund.html"}]', 1, 0),
  ('Netflix', 'Netflix – Livstid [Privat konto]', 'Streaming', 3995, 24995, 'pictures/Netflix.jpg',
   '[{"title":"Hvad får du","text":"Alle nødvendige log in oplysninger, der kræves for at få adgang til din konto. (Det indebærer Kode, og Mail)"},{"title":"Garanti","text":"14 dages garanti medfølger."},{"title":"Refundering","text":"Ingen refundering tilbydes, alle køb er endelige. Læs mere på ","linkText":"vores refusionspolitik.","linkHref":"refund.html"}]', 1, 1),
  ('YouTube-Premium', 'YouTube Premium – 3 måneder [Privat konto]', 'Streaming', 3995, 24995, 'pictures/Yt Premium.jpg',
   '[{"title":"Hvad får du","text":"Alle nødvendige log in oplysninger, der kræves for at få adgang til din konto. (Det indebærer Kode, og Mail)"},{"title":"Garanti","text":"14 dages garanti medfølger."},{"title":"Refundering","text":"Ingen refundering tilbydes, alle køb er endelige. Læs mere på ","linkText":"vores refusionspolitik.","linkHref":"refund.html"}]', 1, 2),
  ('HBO-Max', 'HBO Max – Livstid [Privat konto]', 'Streaming', 3995, 24995, 'pictures/HBO Max.jpg',
   '[{"title":"Hvad får du","text":"Alle nødvendige log in oplysninger, der kræves for at få adgang til din konto. (Det indebærer Kode, og Mail)"},{"title":"Garanti","text":"14 dages garanti medfølger."},{"title":"Refundering","text":"Ingen refundering tilbydes, alle køb er endelige. Læs mere på ","linkText":"vores refusionspolitik.","linkHref":"refund.html"}]', 1, 3),
  ('Paramount', 'Paramount+ – Livstid [Privat konto]', 'Streaming', 3995, 24995, 'pictures/Paramount.jpg',
   '[{"title":"Hvad får du","text":"Alle nødvendige log in oplysninger, der kræves for at få adgang til din konto. (Det indebærer Kode, og Mail)"},{"title":"Garanti","text":"14 dages garanti medfølger."},{"title":"Refundering","text":"Ingen refundering tilbydes, alle køb er endelige. Læs mere på ","linkText":"vores refusionspolitik.","linkHref":"refund.html"}]', 1, 4),
  ('CapCut-Pro', 'CapCut Pro – Livstid [Privat konto]', 'Andet', 3995, 24995, 'pictures/Capcut.jpg',
   '[{"title":"Hvad får du","text":"Alle nødvendige log in oplysninger, der kræves for at få adgang til din konto. (Det indebærer Kode, og Mail)"},{"title":"Garanti","text":"14 dages garanti medfølger."},{"title":"Refundering","text":"Ingen refundering tilbydes, alle køb er endelige. Læs mere på ","linkText":"vores refusionspolitik.","linkHref":"refund.html"}]', 1, 5),
  ('Prime-Video', 'Prime Video – 6 måneder [Privat konto]', 'Streaming', 3995, 24995, 'pictures/Prime video.jpg',
   '[{"title":"Hvad får du","text":"Alle nødvendige log in oplysninger, der kræves for at få adgang til din konto. (Det indebærer Kode, og Mail)"},{"title":"Garanti","text":"14 dages garanti medfølger."},{"title":"Refundering","text":"Ingen refundering tilbydes, alle køb er endelige. Læs mere på ","linkText":"vores refusionspolitik.","linkHref":"refund.html"}]', 1, 6),
  ('Nordvpn', 'NordVPN – Livstid [Privat konto]', 'Andet', 3995, 24995, 'pictures/Nordvpn.jpg',
   '[{"title":"Hvad får du","text":"Alle nødvendige log in oplysninger, der kræves for at få adgang til din konto. (Det indebærer Kode, og Mail)"},{"title":"Garanti","text":"14 dages garanti medfølger."},{"title":"Refundering","text":"Ingen refundering tilbydes, alle køb er endelige. Læs mere på ","linkText":"vores refusionspolitik.","linkHref":"refund.html"}]', 1, 7),
  ('Disney-Plus', 'Disney+ – Livstid [Privat konto]', 'Streaming', 3995, 24995, 'pictures/Disney plus.jpg',
   '[{"title":"Hvad får du","text":"Alle nødvendige log in oplysninger, der kræves for at få adgang til din konto. (Det indebærer Kode, og Mail)"},{"title":"Garanti","text":"14 dages garanti medfølger."},{"title":"Refundering","text":"Ingen refundering tilbydes, alle køb er endelige. Læs mere på ","linkText":"vores refusionspolitik.","linkHref":"refund.html"}]', 1, 8);
