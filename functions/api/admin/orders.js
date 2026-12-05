import { jsonResponse, requireAdminAccess } from "../../_shared.js";

export async function onRequestGet({ request, env }) {
  const accessError = await requireAdminAccess(request, env);
  if (accessError) return accessError;

  const url = new URL(request.url);
  const status = url.searchParams.get("status") || "all";
  const allowed = new Set(["all", "pending", "paid", "refunded", "cancelled"]);
  if (!allowed.has(status)) return jsonResponse({ error: "Ugyldig ordrestatus." }, 400);

  let query = `SELECT id, buyer_ref, total_minor, status, fulfillment_status,
                      created_at, paid_at, expires_at, delivered_at
               FROM orders`;
  const bindings = [];
  if (status !== "all") {
    query += " WHERE status = ?";
    bindings.push(status);
  }
  query += " ORDER BY created_at DESC LIMIT 200";

  let prepared = env.DB.prepare(query);
  if (bindings.length) prepared = prepared.bind(...bindings);
  const orders = await prepared.all();

  const rows = [];
  for (const order of orders.results || []) {
    const items = await env.DB.prepare(
      `SELECT product_slug, product_name, quantity
       FROM order_items
       WHERE order_id = ?
       ORDER BY product_slug`
    ).bind(order.id).all();
    const stock = await env.DB.prepare(
      `SELECT COUNT(*) AS assigned
       FROM product_stock
       WHERE reserved_order_id = ?`
    ).bind(order.id).first();
    rows.push({
      id: order.id,
      buyerRef: order.buyer_ref,
      total: order.total_minor / 100,
      status: order.status,
      fulfillmentStatus: order.fulfillment_status,
      createdAt: order.created_at,
      paidAt: order.paid_at,
      expiresAt: order.expires_at,
      deliveredAt: order.delivered_at,
      items: (items.results || []).map((item) => ({
        slug: item.product_slug,
        name: item.product_name,
        quantity: item.quantity
      })),
      assignedCredentials: stock?.assigned || 0
    });
  }

  return jsonResponse({ orders: rows });
}