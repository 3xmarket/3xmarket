import { jsonResponse } from "../../_shared.js";
import { sha256Hex } from "../../_paygate.js";
import { decryptCredential, releaseExpiredReservations } from "../../_inventory.js";

export async function onRequestGet({ request, env }) {
  await releaseExpiredReservations(env);

  const url = new URL(request.url);
  const orderId = url.searchParams.get("order");
  const nonce = url.searchParams.get("nonce");
  const token = url.searchParams.get("token");
  if (!orderId || (!nonce && !token)) {
    return jsonResponse({ error: "Leveringsoplysningerne mangler." }, 400);
  }

  const suppliedHash = await sha256Hex(nonce || token);
  const order = nonce
    ? await env.DB.prepare(
      `SELECT id, status, fulfillment_status
       FROM orders
       WHERE id = ? AND callback_nonce_hash = ?`
    ).bind(orderId, suppliedHash).first()
    : await env.DB.prepare(
      `SELECT id, status, fulfillment_status
       FROM orders
       WHERE id = ? AND delivery_token_hash = ?`
    ).bind(orderId, suppliedHash).first();
  if (!order) return jsonResponse({ error: "Ordren blev ikke fundet." }, 404);
  if (order.status !== "paid") {
    return jsonResponse({
      error: "Ordren er endnu ikke betalt.",
      status: order.status
    }, 409);
  }
  if (order.fulfillment_status === "needs_review") {
    return jsonResponse({ error: "Leveringen skal gennemgås manuelt." }, 409);
  }

  const stock = await env.DB.prepare(
    `SELECT id, product_slug, credential_ciphertext, credential_nonce,
            delivered_at, delivery_claimed_at
     FROM product_stock
     WHERE reserved_order_id = ?
     ORDER BY created_at ASC, id ASC`
  ).bind(orderId).all();

  if (!stock.results?.length) {
    return jsonResponse({ error: "Der er ingen varer tilknyttet denne ordre." }, 409);
  }

  let credentials;
  try {
    credentials = await Promise.all(stock.results.map(async (row) => ({
      productSlug: row.product_slug,
      credential: await decryptCredential(row, env),
      stockId: row.id
    })));
  } catch (error) {
    console.error("Could not decrypt delivered credentials.", error);
    return jsonResponse({ error: "Leveringen er midlertidigt utilgængelig." }, 503);
  }

  const now = new Date().toISOString();
  await env.DB.batch(stock.results.map((row) => env.DB.prepare(
    `UPDATE product_stock
     SET delivered_at = COALESCE(delivered_at, ?),
         delivery_claimed_at = COALESCE(delivery_claimed_at, ?)
     WHERE id = ?`
  ).bind(now, now, row.id)));

  await env.DB.prepare(
    `UPDATE orders
     SET fulfillment_status = 'delivered',
         delivered_at = COALESCE(delivered_at, ?)
     WHERE id = ?`
  ).bind(now, orderId).run();

  return jsonResponse({
    orderId,
    credentials: credentials.map(({ productSlug, credential }) => ({
      productSlug,
      credential
    }))
  });
}