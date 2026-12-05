import { hashToken, jsonResponse } from "../../_shared.js";
import {
  callbackParameter,
  getPaygateConfig,
  verifyPaygateCallback
} from "../../_paygate.js";

const paymentCoins = new Set(["polygon_usdc", "polygon_usdt"]);

function isPositiveCoinAmount(value) {
  if (typeof value !== "string" || !/^\d{1,12}(?:\.\d{1,18})?$/.test(value)) return false;
  return /[1-9]/.test(value);
}

export async function onRequestGet({ request, env }) {
  const config = getPaygateConfig(env);
  if (!config) return jsonResponse({ error: "Payment callback is not configured." }, 503);
  const requestUrl = new URL(request.url);
  if (
    requestUrl.origin !== new URL(config.callbackBase).origin
    || requestUrl.pathname !== new URL(config.callbackBase).pathname
  ) {
    return jsonResponse({ error: "Payment callback URL is invalid." }, 403);
  }
  if (!await verifyPaygateCallback(request, config.callbackBase)) {
    return jsonResponse({ error: "Payment callback signature is invalid." }, 403);
  }

  const orderId = callbackParameter(request.url, "order");
  const nonce = callbackParameter(request.url, "nonce");
  const valueCoin = callbackParameter(request.url, "value_coin");
  const coin = callbackParameter(request.url, "coin");
  const txid = callbackParameter(request.url, "txid_in");
  const address = callbackParameter(request.url, "address_in");
  if (
    !orderId
    || !/^[0-9a-f-]{36}$/i.test(orderId)
    || !nonce
    || !isPositiveCoinAmount(valueCoin)
    || !paymentCoins.has(coin)
    || !/^0x[a-fA-F0-9]{64}$/.test(txid || "")
    || !/^0x[a-fA-F0-9]{40}$/.test(address || "")
  ) {
    return jsonResponse({ error: "Payment callback data is invalid." }, 400);
  }

  const order = await env.DB.prepare(
    `SELECT id, status, payment_txid, paygate_address, callback_nonce_hash
     FROM orders WHERE id = ?`
  ).bind(orderId).first();
  if (!order) return jsonResponse({ error: "Order not found." }, 404);
  if (
    order.paygate_address?.toLowerCase() !== address.toLowerCase()
    || order.callback_nonce_hash !== await hashToken(nonce)
  ) {
    return jsonResponse({ error: "Payment callback does not match the order." }, 409);
  }
  if (order.status === "paid") {
    if (order.payment_txid !== txid) {
      console.error("PayGate sent a second payment transaction for an already-paid order.");
    }
    return jsonResponse({ received: true });
  }
  if (
    order.status !== "pending"
  ) {
    return jsonResponse({ error: "Payment callback does not match the pending order." }, 409);
  }

  const results = await env.DB.batch([
    env.DB.prepare(
    `UPDATE orders
     SET status = 'paid', paid_at = CURRENT_TIMESTAMP, payment_txid = ?,
         payment_value_coin = ?, payment_coin = ?,
         fulfillment_status = CASE
           WHEN (SELECT COALESCE(SUM(quantity), 0) FROM order_items WHERE order_id = orders.id) > 0
             AND (SELECT COUNT(*) FROM product_stock WHERE reserved_order_id = orders.id)
                 = (SELECT COALESCE(SUM(quantity), 0) FROM order_items WHERE order_id = orders.id)
           THEN 'ready'
           ELSE 'needs_review'
         END
     WHERE id = ? AND status = 'pending' AND callback_nonce_hash = ?`
    ).bind(txid, valueCoin, coin, orderId, order.callback_nonce_hash),
    env.DB.prepare(
      `UPDATE product_stock
       SET reservation_expires_at = NULL
       WHERE reserved_order_id = ?
         AND EXISTS (
           SELECT 1 FROM orders
           WHERE id = ? AND status = 'paid' AND fulfillment_status = 'ready'
         )`
    ).bind(orderId, orderId)
  ]);
  if (!results[0].meta.changes) {
    const latest = await env.DB.prepare(
      "SELECT status, payment_txid FROM orders WHERE id = ?"
    ).bind(orderId).first();
    if (latest?.status === "paid") return jsonResponse({ received: true });
    return jsonResponse({ error: "Payment order changed while processing the callback." }, 409);
  }

  const paidOrder = await env.DB.prepare(
    "SELECT fulfillment_status FROM orders WHERE id = ?"
  ).bind(orderId).first();
  if (paidOrder?.fulfillment_status === "needs_review") {
    console.error("A paid PayGate order does not have all reserved inventory.");
  }

  return jsonResponse({ received: true });
}
