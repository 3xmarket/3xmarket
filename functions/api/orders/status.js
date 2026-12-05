import { hashToken, jsonResponse, readJsonBody } from "../../_shared.js";

export async function onRequestPost({ request, env }) {
  const body = await readJsonBody(request);
  if (body.error) return jsonResponse({ error: body.error }, 400);
  const token = body.value?.orderToken;
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return jsonResponse({ error: "Order access token is invalid." }, 400);
  }

  const order = await env.DB.prepare(
    `SELECT id, status, fulfillment_status
     FROM orders WHERE delivery_token_hash = ?`
  ).bind(await hashToken(token)).first();
  if (!order) return jsonResponse({ error: "Order not found." }, 404);
  return jsonResponse({
    orderReference: order.id,
    paymentStatus: order.status,
    fulfillmentStatus: order.fulfillment_status
  });
}
