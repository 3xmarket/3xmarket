import {
  hashToken,
  InputError,
  isInventoryEncryptionConfigured,
  jsonResponse,
  randomToken,
  readJsonBody
} from "../_shared.js";
import {
  createPaygateWallet,
  createStripePaymentUrl,
  convertDkkToEurMinor,
  getPaygateConfig
} from "../_paygate.js";

const maxCartLines = 20;
const maxQuantityPerProduct = 10;

function validateCheckoutInput(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new InputError("Checkout data must be an object.");
  }
  const email = typeof value.email === "string" ? value.email.trim() : "";
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new InputError("Enter a valid email address.");
  }
  if (!Array.isArray(value.items) || value.items.length === 0 || value.items.length > maxCartLines) {
    throw new InputError("Your cart is empty or contains too many products.");
  }

  const seen = new Set();
  const items = value.items.map((item) => {
    const slug = typeof item?.slug === "string" ? item.slug : "";
    if (
      !/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(slug)
      || seen.has(slug)
      || !Number.isSafeInteger(item.quantity)
      || item.quantity < 1
      || item.quantity > maxQuantityPerProduct
    ) {
      throw new InputError("Cart products or quantities are invalid.");
    }
    seen.add(slug);
    return { slug, quantity: item.quantity };
  });
  return { email, items };
}

async function cancelOrder(env, orderId) {
  await env.DB.prepare(
    "UPDATE product_stock SET reserved_order_id = NULL, reservation_expires_at = NULL WHERE reserved_order_id = ?"
  ).bind(orderId).run();
  await env.DB.prepare(
    "UPDATE orders SET status = 'cancelled' WHERE id = ? AND status = 'pending'"
  ).bind(orderId).run();
}

export async function onRequestPost({ request, env }) {
  const config = getPaygateConfig(env);
  if (!config || !isInventoryEncryptionConfigured(env)) {
    return jsonResponse({ error: "Online payment and inventory delivery are not configured." }, 503);
  }
  if (Number(request.headers.get("content-length")) > 20_000) {
    return jsonResponse({ error: "Checkout request is too large." }, 413);
  }

  const body = await readJsonBody(request);
  if (body.error) return jsonResponse({ error: body.error }, 400);

  let checkout;
  try {
    checkout = validateCheckoutInput(body.value);
  } catch (error) {
    if (error instanceof InputError) return jsonResponse({ error: error.message }, 400);
    throw error;
  }

  const productRows = await Promise.all(checkout.items.map(({ slug }) => env.DB.prepare(
    "SELECT slug, name, price_minor FROM products WHERE slug = ? AND active = 1"
  ).bind(slug).first()));
  if (productRows.some((product) => !product)) {
    return jsonResponse({ error: "One or more products are no longer available." }, 409);
  }

  let totalMinor = 0;
  for (let index = 0; index < checkout.items.length; index += 1) {
    const item = checkout.items[index];
    const productTotal = productRows[index].price_minor * item.quantity;
    if (!Number.isSafeInteger(productTotal) || !Number.isSafeInteger(totalMinor + productTotal)) {
      return jsonResponse({ error: "Order total is too large." }, 400);
    }
    totalMinor += productTotal;
  }
  const paymentTotalMinor = convertDkkToEurMinor(totalMinor);
  if (paymentTotalMinor < 200) {
    return jsonResponse({ error: "Stripe orders must total at least €2.00." }, 400);
  }

  const orderId = crypto.randomUUID();
  const callbackNonce = randomToken();
  const deliveryToken = randomToken();
  const callbackNonceHash = await hashToken(callbackNonce);
  const deliveryTokenHash = await hashToken(deliveryToken);
  const buyerRef = await hashToken(checkout.email.toLowerCase());

  await env.DB.prepare(
    `INSERT INTO orders (
       id, payment_provider, payment_reference, buyer_ref, currency, total_minor, status,
       payment_currency, payment_total_minor, callback_nonce_hash, delivery_token_hash, expires_at
     ) VALUES (?, 'paygate', ?, ?, 'DKK', ?, 'pending', 'EUR', ?, ?, ?, datetime('now', '+1 day'))`
  ).bind(
    orderId,
    orderId,
    buyerRef,
    totalMinor,
    paymentTotalMinor,
    callbackNonceHash,
    deliveryTokenHash
  ).run();

  const itemStatements = checkout.items.map((item, index) => env.DB.prepare(
    `INSERT INTO order_items (order_id, product_slug, product_name, unit_price_minor, quantity)
     VALUES (?, ?, ?, ?, ?)`
  ).bind(orderId, item.slug, productRows[index].name, productRows[index].price_minor, item.quantity));
  await env.DB.batch(itemStatements);

  await env.DB.prepare(
    `UPDATE product_stock
     SET reserved_order_id = NULL, reservation_expires_at = NULL
     WHERE reservation_expires_at IS NOT NULL
       AND reservation_expires_at <= CURRENT_TIMESTAMP
       AND reserved_order_id IN (SELECT id FROM orders WHERE status = 'pending')`
  ).bind().run();

  for (const item of checkout.items) {
    const reservation = await env.DB.prepare(
      `UPDATE product_stock
       SET reserved_order_id = ?, reservation_expires_at = datetime('now', '+1 day')
       WHERE id IN (
         SELECT id FROM product_stock
         WHERE product_slug = ? AND reserved_order_id IS NULL
         ORDER BY created_at, id
         LIMIT ?
       ) AND reserved_order_id IS NULL`
    ).bind(orderId, item.slug, item.quantity).run();

    if (reservation.meta.changes !== item.quantity) {
      await cancelOrder(env, orderId);
      return jsonResponse({ error: "A product in your cart has just sold out. Refresh the catalog and try again." }, 409);
    }
  }

  const callbackUrl = `${config.callbackBase}?order=${encodeURIComponent(orderId)}&nonce=${encodeURIComponent(callbackNonce)}`;
  let wallet;
  try {
    wallet = await createPaygateWallet(config, callbackUrl);
  } catch (error) {
    console.error("Could not create a PayGate payment wallet.", error.message);
    await cancelOrder(env, orderId);
    return jsonResponse({ error: "The payment provider could not start checkout. Please try again." }, 502);
  }

  let paymentUrl;
  try {
    paymentUrl = createStripePaymentUrl(config, wallet.address_in, paymentTotalMinor, checkout.email);
  } catch (error) {
    console.error("Could not create a PayGate payment link.", error.message);
    await cancelOrder(env, orderId);
    return jsonResponse({ error: "The payment provider returned an invalid checkout link." }, 502);
  }
  await env.DB.prepare(
    "UPDATE orders SET paygate_address = ? WHERE id = ? AND status = 'pending'"
  ).bind(wallet.polygon_address_in, orderId).run();

  return jsonResponse({
    orderReference: orderId,
    orderToken: deliveryToken,
    paymentUrl,
    totalDkkMinor: totalMinor,
    paymentEurMinor: paymentTotalMinor
  }, 201);
}
