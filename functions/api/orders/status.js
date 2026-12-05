import { jsonResponse } from "../../_shared.js";
import { sha256Hex } from "../../_paygate.js";

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const orderId = url.searchParams.get("order");
  const nonce = url.searchParams.get("nonce");
  if (!orderId || !nonce) {
    return jsonResponse({ error: "Ordreoplysningerne mangler." }, 400);
  }

  const nonceHash = await sha256Hex(nonce);
  const order = await env.DB.prepare(
    `SELECT id, status, fulfillment_status, expires_at, paid_at
     FROM orders
     WHERE id = ? AND callback_nonce_hash = ?`
  ).bind(orderId, nonceHash).first();
  if (!order) return jsonResponse({ error: "Ordren blev ikke fundet." }, 404);

  return jsonResponse({
    orderId: order.id,
    status: order.status,
    fulfillmentStatus: order.fulfillment_status,
    expiresAt: order.expires_at,
    paidAt: order.paid_at
  });
}
