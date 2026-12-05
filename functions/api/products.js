import { jsonResponse, serializeProduct } from "../_shared.js";

export async function onRequestGet({ env }) {
  const result = await env.DB.prepare(
    `SELECT slug, name, category, price_minor, compare_at_price_minor, image_key,
            description, details_json, active, sort_order,
            (
              SELECT COUNT(*)
              FROM product_stock
              WHERE product_stock.product_slug = products.slug
                AND (
                  product_stock.reserved_order_id IS NULL
                  OR julianday(product_stock.reservation_expires_at) <= julianday(CURRENT_TIMESTAMP)
                )
            ) AS available_stock
     FROM products
     WHERE active = 1
     ORDER BY sort_order ASC, name COLLATE NOCASE ASC`
  ).all();

  return jsonResponse(result.results.map((row) => ({
    ...serializeProduct(row),
    availableQuantity: row.available_stock,
    soldOut: row.available_stock === 0
  })));
}
