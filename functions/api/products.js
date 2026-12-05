import { jsonResponse, serializeProduct } from "../_shared.js";

export async function onRequestGet({ env }) {
  const result = await env.DB.prepare(
    `SELECT slug, name, category, price_minor, compare_at_price_minor, image_key,
            description, details_json, active, sort_order
     FROM products
     WHERE active = 1
     ORDER BY sort_order ASC, name COLLATE NOCASE ASC`
  ).all();

  return jsonResponse(result.results.map(serializeProduct));
}
