import { jsonResponse } from "../../_shared.js";
import { sha256Hex } from "../../_paygate.js";
import { releaseExpiredReservations } from "../../_inventory.js";

export async function onRequestGet({ request, env }) {
  await releaseExpiredReservations(env);
  const url = new URL(request.url);
  const orderId = url.searchParams.get("order");
  const nonce = url.searchParams.get("nonce");
  const token = url.searchParams.get("token");
  if (!orderId || (!nonce && !token)) {
    return jsonResponse({ error: "Ordreoplysningerne mangler." }, 400);
  }

  const suppliedHash = await sha256Hex(nonce || token);
  const order = nonce
    ? await env.DB.prepare(
      `SELECT id, status, fulfillment_status, expires_at, paid_at
       FROM orders
       WHERE id = ? AND callback_nonce_hash = ?`
    ).bind(orderId, suppliedHash).first()
    : await env.DB.prepare(
      `SELECT id, status, fulfillment_status, expires_at, paid_at
       FROM orders
       WHERE id = ? AND delivery_token_hash = ?`
    ).bind(orderId, suppliedHash).first();
  if (!order) return jsonResponse({ error: "Ordren blev ikke fundet." }, 404);

  return jsonResponse({
    orderId: order.id,
    status: order.status,
    fulfillmentStatus: order.fulfillment_status,
    expiresAt: order.expires_at,
    paidAt: order.paid_at
  });
}
