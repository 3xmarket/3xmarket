import {
  InputError,
  jsonResponse,
  productValues,
  readJsonBody,
  requireAdminAccess,
  serializeProduct,
  validateProductInput
} from "../../_shared.js";

export async function onRequestGet({ request, env }) {
  const accessError = await requireAdminAccess(request, env);
  if (accessError) return accessError;

  const result = await env.DB.prepare(
    `SELECT slug, name, category, price_minor, compare_at_price_minor, image_key,
            description, details_json, active, sort_order
     FROM products
     ORDER BY sort_order ASC, name COLLATE NOCASE ASC`
  ).all();

  return jsonResponse(result.results.map(serializeProduct));
}

export async function onRequestPost({ request, env }) {
  const accessError = await requireAdminAccess(request, env);
  if (accessError) return accessError;

  const body = await readJsonBody(request);
  if (body.error) return jsonResponse({ error: body.error }, 400);

  let product;
  try {
    product = validateProductInput(body.value);
  } catch (error) {
    if (error instanceof InputError) return jsonResponse({ error: error.message }, 400);
    throw error;
  }

  const existing = await env.DB.prepare(
    "SELECT slug FROM products WHERE slug = ?"
  ).bind(product.slug).first();
  if (existing) return jsonResponse({ error: "That product ID is already in use." }, 409);

  await env.DB.prepare(
    `INSERT INTO products (
       slug, name, category, price_minor, compare_at_price_minor, image_key,
       description, details_json, active, sort_order, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT MAX(sort_order) + 1 FROM products), 0), CURRENT_TIMESTAMP)`
  ).bind(...productValues(product)).run();

  const row = await env.DB.prepare(
    `SELECT slug, name, category, price_minor, compare_at_price_minor, image_key,
            description, details_json, active, sort_order
     FROM products WHERE slug = ?`
  ).bind(product.slug).first();
  return jsonResponse(serializeProduct(row), 201);
}
