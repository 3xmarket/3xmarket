import {
  encryptStockCredential,
  isInventoryEncryptionConfigured,
  InputError,
  jsonResponse,
  readJsonBody,
  requireAdminAccess
} from "../../../../_shared.js";

const maxCredentialsPerUpload = 100;
const maxCredentialLength = 4096;

function validateCredentials(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > maxCredentialsPerUpload) {
    throw new InputError(`Upload between 1 and ${maxCredentialsPerUpload} credential pairs.`);
  }
  return value.map((credential) => {
    const email = typeof credential?.email === "string" ? credential.email.trim() : "";
    const password = typeof credential?.password === "string" ? credential.password : "";
    if (
      email.length < 3
      || email.length > 254
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      || !password
      || password.length > maxCredentialLength
      || /[\r\n]/.test(password)
    ) {
      throw new InputError("Each stock row must have a valid email and a non-empty password on one line.");
    }
    return { email, password };
  });
}

export async function onRequestPost({ request, env, params }) {
  const accessError = await requireAdminAccess(request, env);
  if (accessError) return accessError;

  if (!isInventoryEncryptionConfigured(env)) {
    return jsonResponse({ error: "Inventory encryption is not configured." }, 503);
  }
  if (Number(request.headers.get("content-length")) > 500_000) {
    return jsonResponse({ error: "Upload must be smaller than 500 KB." }, 413);
  }

  const body = await readJsonBody(request);
  if (body.error) return jsonResponse({ error: body.error }, 400);

  let credentials;
  try {
    credentials = validateCredentials(body.value?.credentials);
  } catch (error) {
    if (error instanceof InputError) return jsonResponse({ error: error.message }, 400);
    throw error;
  }

  const product = await env.DB.prepare(
    "SELECT slug FROM products WHERE slug = ?"
  ).bind(params.slug).first();
  if (!product) return jsonResponse({ error: "Product not found." }, 404);

  const encrypted = await Promise.all(credentials.map(async (credential) => {
    const id = crypto.randomUUID();
    const stored = await encryptStockCredential(env, id, params.slug, credential);
    return [id, params.slug, stored.credentialCiphertext, stored.credentialNonce];
  }));
  const statements = encrypted.map((values) => env.DB.prepare(
    `INSERT INTO product_stock (id, product_slug, credential_ciphertext, credential_nonce)
     VALUES (?, ?, ?, ?)`
  ).bind(...values));

  await env.DB.batch(statements);
  const count = await env.DB.prepare(
    `SELECT COUNT(*) AS available_stock FROM product_stock
     WHERE product_slug = ?
       AND (reserved_order_id IS NULL
            OR (reservation_expires_at <= CURRENT_TIMESTAMP
                AND EXISTS (
                  SELECT 1 FROM orders
                  WHERE orders.id = product_stock.reserved_order_id
                    AND orders.status = 'pending'
                )))`
  ).bind(params.slug).first();

  return jsonResponse({ slug: params.slug, uploaded: encrypted.length, availableStock: count.available_stock }, 201);
}
