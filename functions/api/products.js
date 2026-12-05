import { jsonResponse, serializeProduct } from "../_shared.js";

export async function onRequestGet({ env }) {
  const result = await env.DB.prepare(
    `SELECT products.slug, products.name, products.category, products.price_minor,
            products.compare_at_price_minor, products.image_key, products.description,
            products.details_json, products.active, products.sort_order,
            (SELECT COUNT(*) FROM product_stock
             WHERE product_stock.product_slug = products.slug
               AND (product_stock.reserved_order_id IS NULL
                      OR (product_stock.reservation_expires_at <= CURRENT_TIMESTAMP
                          AND EXISTS (
                            SELECT 1 FROM orders
                            WHERE orders.id = product_stock.reserved_order_id
                              AND orders.status = 'pending'
                          )))) AS available_stock
     FROM products
     WHERE products.active = 1
     ORDER BY products.sort_order ASC, products.name COLLATE NOCASE ASC`
  ).all();

  return jsonResponse(result.results.map(serializeProduct));
}
