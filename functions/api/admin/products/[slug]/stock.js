import {
  InputError,
  jsonResponse,
  readJsonBody,
  requireAdminAccess
} from "../../../../_shared.js";
import { encryptCredential, inventoryUnavailableResponse } from "../../../../_inventory.js";

export async function onRequestGet({ request, env, params }) {
  const accessError = await requireAdminAccess(request, env);
  if (accessError) return accessError;

  const available = await env.DB.prepare(
    `SELECT COUNT(*) AS count
     FROM product_stock
     WHERE product_slug = ?
       AND (
         reserved_order_id IS NULL
         OR julianday(reservation_expires_at) <= julianday(CURRENT_TIMESTAMP)
       )`
  ).bind(params.slug).first();
  const reserved = await env.DB.prepare(
    `SELECT COUNT(*) AS count
     FROM product_stock
     WHERE product_slug = ?
       AND reserved_order_id IS NOT NULL
       AND julianday(reservation_expires_at) > julianday(CURRENT_TIMESTAMP)`
  ).bind(params.slug).first();
  const delivered = await env.DB.prepare(
    `SELECT COUNT(*) AS count
     FROM product_stock
     WHERE product_slug = ? AND delivered_at IS NOT NULL`
  ).bind(params.slug).first();

  return jsonResponse({
    available: available?.count || 0,
    reserved: reserved?.count || 0,
    delivered: delivered?.count || 0
  });
}

export async function onRequestPost({ request, env, params }) {
  const accessError = await requireAdminAccess(request, env);
  if (accessError) return accessError;

  const body = await readJsonBody(request);
  if (body.error) return jsonResponse({ error: body.error }, 400);
  const input = body.value;
  const credentials = Array.isArray(input?.credentials)
    ? input.credentials
    : typeof input?.credential === "string"
      ? [input.credential]
      : [];
  const cleaned = [...new Set(credentials
    .filter((value) => typeof value === "string")
    .map((value) => value.trim())
    .filter((value) => value && value.length <= 10000))]
    .slice(0, 500);

  if (!cleaned.length) return jsonResponse({ error: "Tilføj mindst ét gyldigt lagerprodukt." }, 400);

  try {
    const statements = [];
    for (const credential of cleaned) {
      const encrypted = await encryptCredential(credential, env);
      statements.push(env.DB.prepare(
        `INSERT INTO product_stock (
           id, product_slug, credential_ciphertext, credential_nonce, created_at
         ) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)`
      ).bind(crypto.randomUUID(), params.slug, encrypted.ciphertext, encrypted.nonce));
    }
    await env.DB.batch(statements);
  } catch (error) {
    console.error("Could not add stock credentials.", error);
    return inventoryUnavailableResponse(error);
  }

  return jsonResponse({ added: cleaned.length }, 201);
}

export async function onRequestDelete({ request, env, params }) {
  const accessError = await requireAdminAccess(request, env);
  if (accessError) return accessError;

  const url = new URL(request.url);
  const stockId = url.searchParams.get("id");
  if (!stockId) return jsonResponse({ error: "Lager-ID mangler." }, 400);
  const result = await env.DB.prepare(
    `DELETE FROM product_stock
     WHERE id = ? AND product_slug = ? AND reserved_order_id IS NULL`
  ).bind(stockId, params.slug).run();
  if (!result.meta.changes) {
    return jsonResponse({ error: "Lagervaren blev ikke fundet eller kan ikke slettes." }, 409);
  }
  return jsonResponse({ deleted: true });
}