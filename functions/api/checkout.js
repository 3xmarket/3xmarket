import { jsonResponse, readJsonBody } from "../_shared.js";
import {
  getPayGateConfig,
  isPayGateEnabled,
  payGateUnavailableResponse,
  sha256Hex
} from "../_paygate.js";
import { releaseExpiredReservations, reserveStock } from "../_inventory.js";

function randomHex(length) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function onRequestPost({ request, env }) {
  if (!isPayGateEnabled(env)) return payGateUnavailableResponse();
  await releaseExpiredReservations(env);

  const body = await readJsonBody(request);
  if (body.error) return jsonResponse({ error: body.error }, 400);

  const input = body.value;
  if (!input || !Array.isArray(input.items) || !input.items.length || input.items.length > 50) {
    return jsonResponse({ error: "Kurven skal indeholde mindst ét produkt." }, 400);
  }

  const email = typeof input.email === "string" ? input.email.trim() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return jsonResponse({ error: "Angiv en gyldig e-mailadresse." }, 400);
  }

  const quantities = new Map();
  for (const item of input.items) {
    if (!item
      || typeof item.slug !== "string"
      || !Number.isInteger(item.quantity)
      || item.quantity < 1
      || item.quantity > 100) {
      return jsonResponse({ error: "Kurvens produkter er ugyldige." }, 400);
    }
    quantities.set(item.slug, (quantities.get(item.slug) || 0) + item.quantity);
  }

  let totalMinor = 0;
  const orderItems = [];
  for (const [slug, quantity] of quantities) {
    const product = await env.DB.prepare(
      `SELECT slug, name, price_minor, active
       FROM products
       WHERE slug = ?`
    ).bind(slug).first();
    if (!product || product.active !== 1) {
      return jsonResponse({ error: "Kurven indeholder et produkt, der ikke længere er tilgængeligt." }, 409);
    }
    const stock = await env.DB.prepare(
      `SELECT COUNT(*) AS available
       FROM product_stock
       WHERE product_slug = ?
         AND (
           reserved_order_id IS NULL
           OR julianday(reservation_expires_at) <= julianday(CURRENT_TIMESTAMP)
         )`
    ).bind(slug).first();
    if (!stock || stock.available < quantity) {
      return jsonResponse({
        error: "Der er ikke nok lager tilbage af dette produkt.",
        slug,
        availableQuantity: stock?.available || 0
      }, 409);
    }
    totalMinor += product.price_minor * quantity;
    orderItems.push({
      slug: product.slug,
      name: product.name,
      unitPriceMinor: product.price_minor,
      quantity
    });
  }

  if (!Number.isSafeInteger(totalMinor) || totalMinor <= 0) {
    return jsonResponse({ error: "Ordren kunne ikke beregnes." }, 400);
  }

  const config = getPayGateConfig(env);
  const dkkAmount = (totalMinor / 100).toFixed(2);
  const convertUrl = new URL("/control/convert.php", config.apiUrl);
  convertUrl.searchParams.set("from", "DKK");
  convertUrl.searchParams.set("value", dkkAmount);

  let converted;
  try {
    const response = await fetch(convertUrl.toString(), { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`PayGate conversion failed: HTTP ${response.status}`);
    converted = await response.json();
  } catch (error) {
    console.error("Could not convert checkout amount.", error);
    return jsonResponse({ error: "Betalingen kunne ikke forberedes. Prøv igen senere." }, 503);
  }

  const usdAmount = typeof converted?.value_coin === "string"
    ? converted.value_coin
    : String(converted?.value_coin || "");
  const usdMatch = /^(\d+)(?:\.(\d{1,2}))?$/.exec(usdAmount);
  if (!usdMatch) return jsonResponse({ error: "Betalingsbeløbet kunne ikke valideres." }, 502);
  const usdMinor = Number(usdMatch[1]) * 100 + Number((usdMatch[2] || "").padEnd(2, "0") || 0);
  if (!Number.isSafeInteger(usdMinor) || usdMinor <= 0) {
    return jsonResponse({ error: "Betalingsbeløbet kunne ikke valideres." }, 502);
  }

  const orderId = crypto.randomUUID();
  const nonce = randomHex(32);
  const nonceHash = await sha256Hex(nonce);
  const deliveryToken = randomHex(32);
  const deliveryTokenHash = await sha256Hex(deliveryToken);
  const callbackUrl = new URL("/api/paygate/callback", config.siteOrigin);
  callbackUrl.searchParams.set("order", orderId);
  callbackUrl.searchParams.set("nonce", nonce);

  const walletUrl = new URL("/control/wallet.php", config.apiUrl);
  walletUrl.searchParams.set("address", config.payoutWallet);
  walletUrl.searchParams.set("callback", callbackUrl.toString());

  let wallet;
  try {
    const response = await fetch(walletUrl.toString(), { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`PayGate wallet creation failed: HTTP ${response.status}`);
    wallet = await response.json();
  } catch (error) {
    console.error("Could not create PayGate wallet.", error);
    return jsonResponse({ error: "Betalingen kunne ikke oprettes. Prøv igen senere." }, 503);
  }

  if (typeof wallet.address_in !== "string" || !wallet.address_in) {
    return jsonResponse({ error: "PayGate returnerede ikke en gyldig betalingsadresse." }, 502);
  }

  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  const reservation = await reserveStock(env, orderId, expiresAt, orderItems);
  if (!reservation.reserved) {
    return jsonResponse({
      error: "Lagerniveauet ændrede sig. Fjern mængden, der ikke er tilgængelig, og prøv igen.",
      reservedCount: reservation.reservedCount
    }, 409);
  }

  const statements = [
    env.DB.prepare(
      `INSERT INTO orders (
         id, payment_provider, payment_reference, buyer_ref, currency, total_minor, status,
         payment_currency, payment_total_minor, callback_nonce_hash, delivery_token_hash,
         paygate_address, expires_at
       ) VALUES (?, 'paygate', ?, ?, 'DKK', ?, 'pending', 'USD', ?, ?, ?, ?, ?)`
    ).bind(
      orderId,
      wallet.address_in,
      email,
      totalMinor,
      usdMinor,
      nonceHash,
      deliveryTokenHash,
      wallet.polygon_address_in || null,
      expiresAt
    )
  ];

  for (const item of orderItems) {
    statements.push(env.DB.prepare(
      `INSERT INTO order_items (
         order_id, product_slug, product_name, unit_price_minor, quantity
       ) VALUES (?, ?, ?, ?, ?)`
    ).bind(orderId, item.slug, item.name, item.unitPriceMinor, item.quantity));
  }

  try {
    await env.DB.batch(statements);
  } catch (error) {
    await env.DB.prepare(
      `UPDATE product_stock
       SET reserved_order_id = NULL, reservation_expires_at = NULL
       WHERE reserved_order_id = ?`
    ).bind(orderId).run();
    console.error("Could not store PayGate order.", error);
    return jsonResponse({ error: "Ordren kunne ikke gemmes. Prøv igen senere." }, 500);
  }

  const checkoutUrl = new URL("/pay.php", `https://${config.checkoutDomain}`);
  checkoutUrl.searchParams.set("address", wallet.address_in);
  checkoutUrl.searchParams.set("amount", (usdMinor / 100).toFixed(2));
  checkoutUrl.searchParams.set("email", email);
  checkoutUrl.searchParams.set("currency", "USD");
  checkoutUrl.searchParams.set("domain", config.checkoutDomain);
  checkoutUrl.searchParams.set("logo", `${config.siteOrigin}/pictures/3X-logo.png`);

  const claimUrl = new URL("/api/orders/claim", config.siteOrigin);
  claimUrl.searchParams.set("order", orderId);
  claimUrl.searchParams.set("token", deliveryToken);
  return jsonResponse({
    redirectUrl: checkoutUrl.toString(),
    claimUrl: claimUrl.toString(),
    orderId
  }, 201);
}
