import test from "node:test";
import assert from "node:assert/strict";
import {
  generateKeyPairSync,
  randomBytes,
  sign
} from "node:crypto";
import {
  decryptStockCredential,
  encryptStockCredential,
  hashToken
} from "../functions/_shared.js";
import {
  convertDkkToEurMinor,
  createStripePaymentUrl,
  getPaygateConfig,
  verifyPaygateCallback
} from "../functions/_paygate.js";
import { onRequestPost as createCheckout } from "../functions/api/checkout.js";
import { onRequestGet as paygateCallback } from "../functions/api/paygate/callback.js";
import { onRequestGet as loadPaymentReviews } from "../functions/api/admin/orders.js";
import { onRequestPost as claimOrder } from "../functions/api/orders/claim.js";
import { onRequestPost as uploadStock } from "../functions/api/admin/products/[slug]/stock.js";
import {
  accessEnvironment,
  authorizedRequest,
  withAccessFetch
} from "./helpers/access.mjs";

const paymentEnvironment = {
  PAYGATE_API_BASE_URL: "https://api-example.test",
  PAYGATE_CHECKOUT_DOMAIN: "checkout-example.test",
  PAYGATE_PAYOUT_ADDRESS: "0x1234567890123456789012345678901234567890",
  PUBLIC_SITE_URL: "https://3xmarket.shop"
};

test("Stripe links use the configured checkout host, EUR, and encoded wallet address", () => {
  const config = getPaygateConfig(paymentEnvironment);
  assert.ok(config);
  const url = new URL(createStripePaymentUrl(config, "encrypted%2Faddress%3D%3D", 535, "buyer@example.com"));

  assert.equal(url.origin, "https://checkout-example.test");
  assert.equal(url.pathname, "/process-payment.php");
  assert.equal(url.searchParams.get("address"), "encrypted/address==");
  assert.equal(url.searchParams.get("amount"), "5.35");
  assert.equal(url.searchParams.get("provider"), "stripe");
  assert.equal(url.searchParams.get("currency"), "EUR");
  assert.equal(url.searchParams.get("email"), "buyer@example.com");
});

test("Stripe DKK totals convert to EUR minor units using the fixed rate", () => {
  assert.equal(convertDkkToEurMinor(3_995), 535);
  assert.equal(convertDkkToEurMinor(746_038), 100_000);
  assert.throws(() => convertDkkToEurMinor(0), TypeError);
});

test("shared PayGate hosts cannot be configured", () => {
  assert.equal(getPaygateConfig({
    ...paymentEnvironment,
    PAYGATE_API_BASE_URL: "https://api.paygate.to"
  }), null);
  assert.equal(getPaygateConfig({
    ...paymentEnvironment,
    PAYGATE_CHECKOUT_DOMAIN: "checkout.paygate.to"
  }), null);
});

test("PayGate callback signature verifies the exact raw query string", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const callbackBase = "https://3xmarket.shop/api/paygate/callback";
  const query = "order=order-id&nonce=abc&address_out=%7b%22x%22%3a1%7d&value_coin=10.4";
  const rawUrl = `${callbackBase}?${query}`;
  const signature = sign("RSA-SHA256", Buffer.from(rawUrl), privateKey).toString("base64");
  const headers = {
    "X-PayGate-Key-Id": "test-key",
    "X-PayGate-Signature": signature
  };
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();

  assert.equal(await verifyPaygateCallback(
    new Request(rawUrl, { headers }),
    callbackBase,
    { "test-key": pem }
  ), true);
  assert.equal(await verifyPaygateCallback(
    new Request(`${callbackBase}?${query.replace("%7b", "%7B")}`, { headers }),
    callbackBase,
    { "test-key": pem }
  ), false);
  assert.equal(await verifyPaygateCallback(
    new Request(rawUrl, { headers }),
    callbackBase,
    {}
  ), false);
});

test("inventory credentials are encrypted and bound to their stock row", async () => {
  const env = { INVENTORY_ENCRYPTION_KEY: randomBytes(32).toString("base64url") };
  const secret = { email: "private@example.com", password: "a-very-private-password" };
  const encrypted = await encryptStockCredential(env, "stock-id", "spotify", secret);
  const row = {
    id: "stock-id",
    product_slug: "spotify",
    credential_ciphertext: encrypted.credentialCiphertext,
    credential_nonce: encrypted.credentialNonce
  };

  assert.equal(encrypted.credentialCiphertext.includes(secret.password), false);
  assert.deepEqual(await decryptStockCredential(env, row), secret);
  await assert.rejects(
    decryptStockCredential(env, { ...row, product_slug: "another-product" })
  );
});

test("checkout fails closed until payment and encryption settings are configured", async () => {
  let databaseTouched = false;
  const response = await createCheckout({
    request: new Request("https://3xmarket.shop/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "buyer@example.com", items: [{ slug: "item", quantity: 1 }] })
    }),
    env: { DB: { prepare() { databaseTouched = true; throw new Error("Database should not be used."); } } }
  });

  assert.equal(response.status, 503);
  assert.equal(databaseTouched, false);
});

test("admin stock uploads require Access and store only encrypted pairs", async () => {
  const key = randomBytes(32).toString("base64url");
  const inserted = [];
  const DB = {
    prepare(sql) {
      return {
        bind(...values) {
          if (sql.startsWith("SELECT slug FROM products")) {
            return { first: async () => ({ slug: "spotify" }) };
          }
          if (sql.startsWith("INSERT INTO product_stock")) {
            return { run: async () => { inserted.push(values); } };
          }
          if (sql.startsWith("SELECT COUNT(*) AS available_stock")) {
            return { first: async () => ({ available_stock: inserted.length }) };
          }
          throw new Error(`Unexpected SQL: ${sql}`);
        }
      };
    },
    async batch(statements) {
      for (const statement of statements) await statement.run();
    }
  };
  const request = authorizedRequest("https://3xmarket.shop/api/admin/products/spotify/stock", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      credentials: [
        { email: "one@example.com", password: "private-one" },
        { email: "two@example.com", password: "private-two" }
      ]
    })
  });
  const response = await withAccessFetch(
    async () => { throw new Error("Unexpected outgoing request."); },
    () => uploadStock({
      request,
      env: accessEnvironment({ DB, INVENTORY_ENCRYPTION_KEY: key }),
      params: { slug: "spotify" }
    })
  );
  const result = await response.json();

  assert.equal(response.status, 201);
  assert.equal(result.uploaded, 2);
  assert.equal(result.availableStock, 2);
  assert.equal(inserted.length, 2);
  assert.equal(inserted[0][2].includes("private-one"), false);
  assert.deepEqual(await decryptStockCredential({
    INVENTORY_ENCRYPTION_KEY: key
  }, {
    id: inserted[0][0],
    product_slug: inserted[0][1],
    credential_ciphertext: inserted[0][2],
    credential_nonce: inserted[0][3]
  }), { email: "one@example.com", password: "private-one" });
});

test("admin payment review list exposes no buyer capability or credential fields", async () => {
  const request = authorizedRequest("https://3xmarket.shop/api/admin/orders");
  const DB = {
    prepare(sql) {
      assert.match(sql, /fulfillment_status = 'needs_review'/);
      return {
        all: async () => ({
          results: [{
            id: "order-id",
            created_at: "2026-01-01",
            total_minor: 3_995,
            payment_total_minor: 535,
            payment_currency: "EUR",
            delivery_token_hash: "must-not-be-selected",
            buyer_email: "must-not-be-selected"
          }]
        })
      };
    }
  };
  const response = await withAccessFetch(
    async () => { throw new Error("Unexpected outgoing request."); },
    () => loadPaymentReviews({ request, env: accessEnvironment({ DB }) })
  );
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(result.orders[0]), [
    "id",
    "createdAt",
    "totalDkkMinor",
    "paymentTotalMinor",
    "paymentCurrency"
  ]);
  assert.equal(JSON.stringify(result).includes("must-not-be-selected"), false);
});

test("checkout uses D1 prices, reserves inventory, and creates a Stripe EUR link", async () => {
  const key = randomBytes(32).toString("base64url");
  let orderValues;
  let orderItemValues;
  let reservationValues;
  let requestedCallback;
  const DB = {
    prepare(sql) {
      return {
        bind(...values) {
          if (sql.startsWith("SELECT slug, name, price_minor")) {
            return { first: async () => ({ slug: "spotify", name: "Spotify", price_minor: 3_995 }) };
          }
          if (sql.startsWith("INSERT INTO orders")) {
            return { run: async () => { orderValues = values; } };
          }
          if (sql.startsWith("INSERT INTO order_items")) {
            return { run: async () => { orderItemValues = values; } };
          }
          if (sql.startsWith("UPDATE orders SET paygate_address")) {
            return { run: async () => ({ meta: { changes: 1 } }) };
          }
          return {
            run: async () => {
              if (sql.includes("SET reserved_order_id = NULL")) return { meta: { changes: 0 } };
              if (sql.includes("SET reserved_order_id = ?")) {
                reservationValues = values;
                return { meta: { changes: values[2] } };
              }
              throw new Error(`Unexpected SQL: ${sql}`);
            }
          }
        }
      };
    },
    async batch(statements) {
      await Promise.all(statements.map((statement) => statement.run()));
    }
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    assert.equal(url.origin, "https://api-example.test");
    assert.equal(url.pathname, "/control/wallet.php");
    requestedCallback = url.searchParams.get("callback");
    return new Response(JSON.stringify({
      address_in: "encrypted%2Faddress%3D%3D",
      polygon_address_in: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd"
    }), { headers: { "Content-Type": "application/json" } });
  };

  try {
    const response = await createCheckout({
      request: new Request("https://3xmarket.shop/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "buyer@example.com",
          items: [{ slug: "spotify", quantity: 1, price: 0.01 }]
        })
      }),
      env: {
        DB,
        ...paymentEnvironment,
        INVENTORY_ENCRYPTION_KEY: key
      }
    });
    const result = await response.json();
    const paymentUrl = new URL(result.paymentUrl);

    assert.equal(response.status, 201);
    assert.equal(orderValues[3], 3_995);
    assert.equal(orderValues[4], 535);
    assert.deepEqual(orderItemValues.slice(1), ["spotify", "Spotify", 3_995, 1]);
    assert.equal(reservationValues[1], "spotify");
    assert.equal(reservationValues[2], 1);
    assert.match(requestedCallback, /^https:\/\/3xmarket\.shop\/api\/paygate\/callback\?order=/);
    assert.equal(paymentUrl.origin, "https://checkout-example.test");
    assert.equal(paymentUrl.searchParams.get("provider"), "stripe");
    assert.equal(paymentUrl.searchParams.get("currency"), "EUR");
    assert.equal(paymentUrl.searchParams.get("amount"), "5.35");
    assert.equal(paymentUrl.searchParams.get("address"), "encrypted/address==");
    assert.match(result.orderToken, /^[A-Za-z0-9_-]{43}$/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("callback rejects unsigned requests before reading or changing orders", async () => {
  const response = await paygateCallback({
    request: new Request(
      "https://3xmarket.shop/api/paygate/callback?order=123e4567-e89b-12d3-a456-426614174000&nonce=abc"
    ),
    env: { ...paymentEnvironment, DB: { prepare() { throw new Error("Database should not be used."); } } }
  });

  assert.equal(response.status, 403);
});

test("a paid order can reveal encrypted stock only once", async () => {
  const env = { INVENTORY_ENCRYPTION_KEY: randomBytes(32).toString("base64url") };
  const orderToken = randomBytes(32).toString("base64url");
  const tokenHash = await hashToken(orderToken);
  const credential = { email: "private@example.com", password: "one-time-secret" };
  const encrypted = await encryptStockCredential(env, "stock-id", "spotify", credential);
  let delivered = false;
  let stockRows = [{
    id: "stock-id",
    product_slug: "spotify",
    credential_ciphertext: encrypted.credentialCiphertext,
    credential_nonce: encrypted.credentialNonce
  }];
  const DB = {
    prepare(sql) {
      return {
        bind(...values) {
          if (sql.includes("FROM orders WHERE delivery_token_hash")) {
            return {
              first: async () => values[0] === tokenHash
                ? { id: "order-id", status: "paid", fulfillment_status: delivered ? "delivered" : "ready" }
                : null
            };
          }
          if (sql.includes("FROM product_stock")
            && sql.includes("WHERE product_stock.reserved_order_id")) {
            return { all: async () => ({ results: stockRows }) };
          }
          if (sql.includes("SUM(quantity)")) {
            return { first: async () => ({ quantity: 1 }) };
          }
          if (sql.startsWith("DELETE FROM product_stock")) {
            return {
              all: async () => {
                if (delivered || values[2] !== tokenHash) return { results: [] };
                const removed = stockRows.map(({ id }) => ({ id }));
                stockRows = [];
                return { results: removed };
              }
            };
          }
          if (sql.startsWith("UPDATE orders")) {
            return {
              run: async () => {
                delivered = true;
                return { meta: { changes: 1 } };
              }
            };
          }
          throw new Error(`Unexpected SQL: ${sql}`);
        }
      };
    },
    async batch(statements) {
      const results = [];
      for (const statement of statements) {
        results.push(statement.all ? await statement.all() : await statement.run());
      }
      return results;
    }
  };
  const request = () => new Request("https://3xmarket.shop/api/orders/claim", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ orderToken })
  });

  env.DB = DB;
  const first = await claimOrder({ request: request(), env });
  const firstResult = await first.json();
  const second = await claimOrder({ request: request(), env });

  assert.equal(first.status, 200);
  assert.deepEqual(firstResult.credentials, [{ productName: "spotify", ...credential }]);
  assert.equal(stockRows.length, 0);
  assert.equal(second.status, 410);
});
