import {
  InputError,
  jsonResponse,
  readJsonBody,
  requireAdminAccess,
  serializeProduct,
  validateProductInput
} from "../../../_shared.js";

export async function onRequestPut({ request, env, params }) {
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

  if (product.slug !== params.slug) {
    return jsonResponse({ error: "Product IDs cannot be changed after creation." }, 400);
  }

  const result = await env.DB.prepare(
    `UPDATE products
     SET name = ?, category = ?, price_minor = ?, compare_at_price_minor = ?,
         image_key = ?, description = ?, details_json = ?, active = ?,
         updated_at = CURRENT_TIMESTAMP
     WHERE slug = ?`
  ).bind(
    product.name,
    product.category,
    product.priceMinor,
    product.compareAtPriceMinor,
    product.imageKey,
    product.description,
    JSON.stringify(product.details),
    product.active ? 1 : 0,
    product.slug
  ).run();

  if (!result.meta.changes) return jsonResponse({ error: "Product not found." }, 404);

  const row = await env.DB.prepare(
    `SELECT slug, name, category, price_minor, compare_at_price_minor, image_key,
            description, details_json, active, sort_order,
            (
              SELECT COUNT(*) FROM product_stock
              WHERE product_stock.product_slug = products.slug
                AND (
                  reserved_order_id IS NULL
                  OR julianday(reservation_expires_at) <= julianday(CURRENT_TIMESTAMP)
                )
            ) AS available_stock,
            (
              SELECT COUNT(*) FROM product_stock
              WHERE product_stock.product_slug = products.slug
                AND reserved_order_id IS NOT NULL
                AND (julianday(reservation_expires_at) > julianday(CURRENT_TIMESTAMP) OR delivered_at IS NOT NULL)
            ) AS reserved_stock
     FROM products WHERE slug = ?`
  ).bind(product.slug).first();
  return jsonResponse({
    ...serializeProduct(row),
    availableQuantity: row.available_stock,
    reservedQuantity: row.reserved_stock,
    soldOut: row.available_stock === 0
  });
}

export async function onRequestDelete({ request, env, params }) {
  const accessError = await requireAdminAccess(request, env);
  if (accessError) return accessError;

  const permanent = new URL(request.url).searchParams.get("permanent") === "1";
  if (!permanent) {
    const result = await env.DB.prepare(
      "UPDATE products SET active = 0, updated_at = CURRENT_TIMESTAMP WHERE slug = ?"
    ).bind(params.slug).run();

    if (!result.meta.changes) return jsonResponse({ error: "Product not found." }, 404);
    return jsonResponse({ slug: params.slug, active: false });
  }

  const product = await env.DB.prepare(
    "SELECT image_key FROM products WHERE slug = ?"
  ).bind(params.slug).first();
  if (!product) return jsonResponse({ error: "Product not found." }, 404);

  const result = await env.DB.prepare(
    "DELETE FROM products WHERE slug = ?"
  ).bind(params.slug).run();
  if (!result.meta.changes) return jsonResponse({ error: "Product not found." }, 404);

  const imageKey = product.image_key || "";
  let imageRemoved = false;
  let cleanupWarning;
  if (imageKey && !imageKey.startsWith("pictures/")) {
    try {
      const remainingReference = await env.DB.prepare(
        "SELECT slug FROM products WHERE image_key = ? LIMIT 1"
      ).bind(imageKey).first();
      if (!remainingReference) {
        if (!env.PRODUCT_IMAGES) {
          cleanupWarning = "The product was deleted, but its image could not be cleaned up.";
        } else {
          await env.PRODUCT_IMAGES.delete(imageKey);
          imageRemoved = true;
        }
      }
    } catch (error) {
      console.error("Could not clean up the unreferenced product image.", error);
      cleanupWarning = "The product was deleted, but its image could not be cleaned up.";
    }
  }

  return jsonResponse({
    slug: params.slug,
    deleted: true,
    imageRemoved,
    ...(cleanupWarning ? { cleanupWarning } : {})
  });
}
