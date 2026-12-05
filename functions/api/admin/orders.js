import { jsonResponse, requireAdminAccess } from "../../_shared.js";

export async function onRequestGet({ request, env }) {
  const accessError = await requireAdminAccess(request, env);
  if (accessError) return accessError;

  const result = await env.DB.prepare(
    `SELECT id, created_at, total_minor, payment_total_minor, payment_currency
     FROM orders
     WHERE status = 'paid' AND fulfillment_status = 'needs_review'
     ORDER BY paid_at DESC
     LIMIT 50`
  ).all();

  return jsonResponse({
    orders: result.results.map((order) => ({
      id: order.id,
      createdAt: order.created_at,
      totalDkkMinor: order.total_minor,
      paymentTotalMinor: order.payment_total_minor,
      paymentCurrency: order.payment_currency
    }))
  });
}
