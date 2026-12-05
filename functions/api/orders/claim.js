import {
  decryptStockCredential,
  hashToken,
  isInventoryEncryptionConfigured,
  jsonResponse,
  readJsonBody
} from "../../_shared.js";

export async function onRequestPost({ request, env }) {
  if (!isInventoryEncryptionConfigured(env)) {
    return jsonResponse({ error: "Inventory decryption is not configured." }, 503);
  }
  const body = await readJsonBody(request);
  if (body.error) return jsonResponse({ error: body.error }, 400);
  const token = body.value?.orderToken;
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return jsonResponse({ error: "Order access token is invalid." }, 400);
  }
  const tokenHash = await hashToken(token);
  const order = await env.DB.prepare(
    `SELECT id, status, fulfillment_status
     FROM orders WHERE delivery_token_hash = ?`
  ).bind(tokenHash).first();
  if (!order) return jsonResponse({ error: "Order not found." }, 404);
  if (order.status !== "paid") return jsonResponse({ error: "Payment has not been verified yet." }, 409);
  if (order.fulfillment_status !== "ready") {
    return jsonResponse({
      error: order.fulfillment_status === "delivered"
        ? "These credentials have already been revealed and cannot be recovered."
        : "This order is not ready for delivery. Contact support for help."
    }, order.fulfillment_status === "delivered" ? 410 : 409);
  }

  const stock = await env.DB.prepare(
    `SELECT product_stock.id, product_stock.product_slug,
            product_stock.credential_ciphertext, product_stock.credential_nonce,
            order_items.product_name
     FROM product_stock
     LEFT JOIN order_items
       ON order_items.order_id = product_stock.reserved_order_id
      AND order_items.product_slug = product_stock.product_slug
     WHERE product_stock.reserved_order_id = ?
     ORDER BY product_stock.product_slug, product_stock.created_at, product_stock.id`
  ).bind(order.id).all();
  const expected = await env.DB.prepare(
    "SELECT COALESCE(SUM(quantity), 0) AS quantity FROM order_items WHERE order_id = ?"
  ).bind(order.id).first();
  if (!stock.results.length || stock.results.length !== expected.quantity) {
    await env.DB.prepare(
      "UPDATE orders SET fulfillment_status = 'needs_review' WHERE id = ? AND fulfillment_status = 'ready'"
    ).bind(order.id).run();
    return jsonResponse({ error: "Inventory could not be verified. Contact support for help." }, 409);
  }

  const credentials = await Promise.all(stock.results.map(async (row) => ({
    productName: row.product_name || row.product_slug,
    ...await decryptStockCredential(env, row)
  })));
  const claimed = await env.DB.batch([
    env.DB.prepare(
    `DELETE FROM product_stock
     WHERE reserved_order_id = ?
       AND EXISTS (
         SELECT 1 FROM orders
         WHERE id = ? AND status = 'paid' AND fulfillment_status = 'ready'
           AND delivery_token_hash = ?
       )
     RETURNING id`
    ).bind(order.id, order.id, tokenHash),
    env.DB.prepare(
      `UPDATE orders
       SET fulfillment_status = 'delivered', delivered_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status = 'paid' AND fulfillment_status = 'ready'
         AND delivery_token_hash = ?`
    ).bind(order.id, tokenHash)
  ]);
  if (
    claimed[0].results.length !== stock.results.length
    || claimed[1].meta.changes !== 1
  ) {
    return jsonResponse({
      error: "These credentials have already been revealed and cannot be recovered."
    }, 410);
  }

  return jsonResponse({ credentials });
}
