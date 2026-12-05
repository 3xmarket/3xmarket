import { jsonResponse } from "./_shared.js";

function base64Encode(bytes) {
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary);
}

function base64Decode(value) {
  const normalized = value.trim().replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function getEncryptionKey(env) {
  if (typeof env.STOCK_ENCRYPTION_KEY !== "string" || !env.STOCK_ENCRYPTION_KEY.trim()) {
    throw new Error("STOCK_ENCRYPTION_KEY is not configured.");
  }
  let raw;
  try {
    raw = base64Decode(env.STOCK_ENCRYPTION_KEY.trim());
  } catch {
    throw new Error("STOCK_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  }
  if (raw.length !== 32) {
    throw new Error("STOCK_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  }
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptCredential(credential, env) {
  const key = await getEncryptionKey(env);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(credential);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, plaintext);
  return {
    ciphertext: base64Encode(new Uint8Array(ciphertext)),
    nonce: base64Encode(nonce)
  };
}

export async function decryptCredential(row, env) {
  const key = await getEncryptionKey(env);
  const ciphertext = base64Decode(row.credential_ciphertext || row.ciphertext);
  const nonce = base64Decode(row.credential_nonce || row.nonce);
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, ciphertext);
  return new TextDecoder().decode(plaintext);
}

export async function releaseExpiredReservations(env, now = new Date().toISOString()) {
  await env.DB.prepare(
    `UPDATE product_stock
     SET reserved_order_id = NULL, reservation_expires_at = NULL
     WHERE reserved_order_id IS NOT NULL
       AND reservation_expires_at <= ?`
  ).bind(now).run();

  await env.DB.prepare(
    `UPDATE orders
     SET status = 'cancelled',
         fulfillment_status = 'awaiting_payment'
     WHERE status = 'pending'
       AND expires_at <= ?`
  ).bind(now).run();
}

export async function reserveStock(env, orderId, expiresAt, items) {
  await releaseExpiredReservations(env);
  const statements = [];
  for (const item of items) {
    statements.push(env.DB.prepare(
      `UPDATE product_stock
       SET reserved_order_id = ?, reservation_expires_at = ?
       WHERE id IN (
         SELECT id FROM product_stock
         WHERE product_slug = ?
           AND (reserved_order_id IS NULL OR reservation_expires_at <= ?)
         ORDER BY created_at ASC, id ASC
         LIMIT ?
       )
       RETURNING id`
    ).bind(orderId, expiresAt, item.slug, expiresAt, item.quantity));
  }
  const results = await env.DB.batch(statements);
  const reserved = results.reduce(
    (sum, result) => sum + (Array.isArray(result.results) ? result.results.length : 0),
    0
  );
  const expected = items.reduce((sum, item) => sum + item.quantity, 0);
  if (reserved !== expected) {
    await env.DB.prepare(
      `UPDATE product_stock
       SET reserved_order_id = NULL, reservation_expires_at = NULL
       WHERE reserved_order_id = ?`
    ).bind(orderId).run();
    return { reserved: false, reservedCount: reserved };
  }
  return { reserved: true, reservedCount: reserved };
}

export function inventoryUnavailableResponse(error) {
  if (error?.message?.includes("STOCK_ENCRYPTION_KEY")) {
    return jsonResponse({ error: "Lagerkryptering er endnu ikke konfigureret." }, 503);
  }
  return jsonResponse({ error: "Lagerbehandlingen mislykkedes. Prøv igen senere." }, 500);
}
