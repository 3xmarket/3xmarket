import { jsonResponse } from "../../_shared.js";
import { sha256Hex, verifyPayGateCallback } from "../../_paygate.js";

function decimalToMinor(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const minor = Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0") || 0);
  return Number.isSafeInteger(minor) ? minor : null;
}

export async function onRequestGet({ request, env }) {
  const verified = await verifyPayGateCallback(request, env);
  if (!verified) return jsonResponse({ error: "Invalid PayGate callback." }, 403);

  const url = new URL(request.url);
  const orderId = url.searchParams.get("order");
  const nonce = url.searchParams.get("nonce");
  const valueCoin = url.searchParams.get("value_coin");
  const txidIn = url.searchParams.get("txid_in");
  const addressIn = url.searchParams.get("address_in");
  if (!orderId || !nonce || !valueCoin || !txidIn) {
    return jsonResponse({ error: "Incomplete PayGate callback." }, 400);
  }

  const nonceHash = await sha256Hex(nonce);
  const order = await env.DB.prepare(
    `SELECT id, payment_total_minor, paygate_address
     FROM orders
     WHERE id = ? AND callback_nonce_hash = ?`
  ).bind(orderId, nonceHash).first();
  if (!order) return jsonResponse({ error: "Unknown or expired order." }, 404);

  const receivedMinor = decimalToMinor(valueCoin);
  if (receivedMinor === null) return jsonResponse({ error: "Invalid payment amount." }, 400);
  if (receivedMinor < order.payment_total_minor) {
    return jsonResponse({ error: "Payment amount is insufficient." }, 400);
  }

  if (addressIn
    && typeof order.paygate_address === "string"
    && addressIn.toLowerCase() !== order.paygate_address.toLowerCase()) {
    return jsonResponse({ error: "Payment address mismatch." }, 400);
  }

  await env.DB.prepare(
    `UPDATE orders
     SET status = 'paid',
         paid_at = COALESCE(paid_at, CURRENT_TIMESTAMP),
         payment_txid = COALESCE(payment_txid, ?),
         fulfillment_status = 'ready'
     WHERE id = ?`
  ).bind(txidIn, orderId).run();

  const items = await env.DB.prepare(
    `SELECT product_slug, quantity FROM order_items WHERE order_id = ?`
  ).bind(orderId).all();
  let stockComplete = true;
  for (const item of items.results || []) {
    const count = await env.DB.prepare(
      `SELECT COUNT(*) AS reserved
       FROM product_stock
       WHERE reserved_order_id = ? AND product_slug = ?`
    ).bind(orderId, item.product_slug).first();
    if (!count || count.reserved !== item.quantity) stockComplete = false;
  }

  if (!stockComplete) {
    await env.DB.prepare(
      `UPDATE orders
       SET fulfillment_status = 'needs_review'
       WHERE id = ?`
    ).bind(orderId).run();
  }

  return new Response("OK", {
    status: 200,
    headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" }
  });
}
