export class InputError extends Error {}

const accessKeyCache = new Map();
const accessKeyCacheTtl = 5 * 60 * 1000;
let inventoryKeySecret;
let inventoryKeyPromise;

export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

function decodeBase64Url(value) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function encodeBase64Url(bytes) {
  let binary = "";
  bytes.forEach((value) => { binary += String.fromCharCode(value); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomToken() {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export function isInventoryEncryptionConfigured(env) {
  const secret = env.INVENTORY_ENCRYPTION_KEY;
  if (typeof secret !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(secret)) return false;
  try {
    return decodeBase64Url(secret).length === 32;
  } catch {
    return false;
  }
}

export async function hashToken(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return encodeBase64Url(new Uint8Array(digest));
}

async function importInventoryKey(env) {
  const secret = env.INVENTORY_ENCRYPTION_KEY;
  if (!isInventoryEncryptionConfigured(env)) {
    throw new Error("Inventory encryption is not configured with a 32-byte base64url key.");
  }
  if (secret === inventoryKeySecret && inventoryKeyPromise) return inventoryKeyPromise;
  const bytes = decodeBase64Url(secret);
  if (bytes.length !== 32) throw new Error("Inventory encryption key must contain 32 bytes.");
  inventoryKeySecret = secret;
  inventoryKeyPromise = crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  return inventoryKeyPromise;
}

export async function encryptStockCredential(env, stockId, productSlug, credential) {
  const key = await importInventoryKey(env);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const additionalData = new TextEncoder().encode(`${stockId}:${productSlug}`);
  const plaintext = new TextEncoder().encode(JSON.stringify(credential));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData },
    key,
    plaintext
  );
  return {
    credentialNonce: encodeBase64Url(nonce),
    credentialCiphertext: encodeBase64Url(new Uint8Array(ciphertext))
  };
}

export async function decryptStockCredential(env, row) {
  const key = await importInventoryKey(env);
  const nonce = decodeBase64Url(row.credential_nonce);
  const ciphertext = decodeBase64Url(row.credential_ciphertext);
  if (nonce.length !== 12 || ciphertext.length < 17) {
    throw new Error("Stored inventory credential has an invalid encrypted format.");
  }
  const additionalData = new TextEncoder().encode(`${row.id}:${row.product_slug}`);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: nonce, additionalData },
    key,
    ciphertext
  );
  const credential = JSON.parse(new TextDecoder().decode(plaintext));
  if (
    !credential
    || typeof credential.email !== "string"
    || typeof credential.password !== "string"
  ) {
    throw new Error("Stored inventory credential is invalid.");
  }
  return credential;
}

async function getAccessKeys(teamDomain) {
  const cached = accessKeyCache.get(teamDomain);
  if (cached && cached.expiresAt > Date.now()) return cached.keys;

  const response = await fetch(`${teamDomain}/cdn-cgi/access/certs`, {
    headers: { Accept: "application/json" }
  });
  if (!response.ok) {
    throw new Error(`Cloudflare Access key lookup failed (HTTP ${response.status}).`);
  }

  const jwks = await response.json();
  if (!Array.isArray(jwks?.keys) || !jwks.keys.length) {
    throw new Error("Cloudflare Access did not return signing keys.");
  }

  accessKeyCache.set(teamDomain, {
    keys: jwks.keys,
    expiresAt: Date.now() + accessKeyCacheTtl
  });
  return jwks.keys;
}

async function hasValidAccessToken(token, teamDomain, audience) {
  if (typeof token !== "string" || token.length > 8192) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;

  let header;
  let claims;
  try {
    header = JSON.parse(new TextDecoder().decode(decodeBase64Url(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(decodeBase64Url(parts[1])));
  } catch {
    return false;
  }

  if (header.alg !== "RS256" || typeof header.kid !== "string") return false;
  const tokenAudiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const now = Math.floor(Date.now() / 1000);
  if (
    claims.iss !== teamDomain
    || !tokenAudiences.includes(audience)
    || !Number.isFinite(claims.exp)
    || claims.exp <= now
    || (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now))
  ) {
    return false;
  }

  let signature;
  try {
    signature = decodeBase64Url(parts[2]);
  } catch {
    return false;
  }

  const keys = await getAccessKeys(teamDomain);
  const jwk = keys.find((key) => key.kid === header.kid && key.kty === "RSA");
  if (!jwk) return false;

  const publicKey = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  return crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    publicKey,
    signature,
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
  );
}

export async function requireAdminAccess(request, env) {
  const teamDomain = typeof env.CF_ACCESS_TEAM_DOMAIN === "string"
    ? env.CF_ACCESS_TEAM_DOMAIN.replace(/\/+$/, "")
    : "";
  let parsedTeamDomain;
  try {
    parsedTeamDomain = new URL(teamDomain);
  } catch {
    return jsonResponse({ error: "Admin access is not configured." }, 503);
  }
  if (
    parsedTeamDomain.protocol !== "https:"
    || parsedTeamDomain.origin !== teamDomain
    || !env.CF_ACCESS_AUD
  ) {
    return jsonResponse({ error: "Admin access is not configured." }, 503);
  }

  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) return jsonResponse({ error: "Cloudflare Access sign-in is required." }, 401);

  let valid;
  try {
    valid = await hasValidAccessToken(token, teamDomain, env.CF_ACCESS_AUD);
  } catch (error) {
    console.error("Could not validate Cloudflare Access credentials.", error);
    return jsonResponse({ error: "Admin access verification is temporarily unavailable." }, 503);
  }
  return valid
    ? null
    : jsonResponse({ error: "Cloudflare Access sign-in is required." }, 401);
}

export async function readJsonBody(request) {
  if (!request.headers.get("content-type")?.includes("application/json")) {
    return { error: "Content-Type must be application/json." };
  }

  try {
    return { value: await request.json() };
  } catch {
    return { error: "Request body must contain valid JSON." };
  }
}

function toMinorUnits(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new InputError(`${label} must be a positive number.`);
  }

  const minorUnits = Math.round(value * 100);
  if (!Number.isSafeInteger(minorUnits) || Math.abs(value * 100 - minorUnits) > 0.000001) {
    throw new InputError(`${label} can have at most two decimal places.`);
  }
  return minorUnits;
}

function isSafeDetailHref(href) {
  try {
    const url = new URL(href, "https://storefront.invalid");
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

export function validateProductInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new InputError("Product data must be an object.");
  }

  const slug = typeof input.slug === "string" ? input.slug.trim() : "";
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const category = typeof input.category === "string" ? input.category.trim() : "";
  const description = typeof input.description === "string" ? input.description.trim() : "";

  if (!/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(slug)) {
    throw new InputError("Product ID can contain letters, numbers, and single hyphens.");
  }
  if (!name || name.length > 160) {
    throw new InputError("Product name must contain 1 to 160 characters.");
  }
  if (!["Streaming", "Andet"].includes(category)) {
    throw new InputError("Choose a supported product category.");
  }
  if (description.length > 5000) {
    throw new InputError("Description must be 5,000 characters or fewer.");
  }

  const priceMinor = toMinorUnits(input.price, "Price");
  let compareAtPriceMinor = null;
  if (input.compareAtPrice !== null && input.compareAtPrice !== undefined && input.compareAtPrice !== "") {
    compareAtPriceMinor = toMinorUnits(input.compareAtPrice, "Original price");
    if (compareAtPriceMinor <= priceMinor) {
      throw new InputError("Original price must be greater than the current price.");
    }
  }

  const imageKey = typeof input.imageKey === "string" ? input.imageKey.trim() : "";
  const isLegacyImagePath = imageKey.startsWith("pictures/")
    && /^[A-Za-z0-9._/ -]+$/.test(imageKey);
  if (imageKey.length > 200
    || (imageKey
      && ((!/^[A-Za-z0-9._/-]+$/.test(imageKey) && !isLegacyImagePath)
        || imageKey.includes("..")))) {
    throw new InputError("Product photo reference is invalid.");
  }

  const details = input.details === undefined ? [] : input.details;
  if (!Array.isArray(details) || details.length > 20 || details.some((detail) => (
    !detail
      || typeof detail.title !== "string"
      || typeof detail.text !== "string"
      || detail.title.length > 120
      || detail.text.length > 1000
      || (detail.linkText !== undefined
        && (typeof detail.linkText !== "string" || detail.linkText.length > 200))
      || (detail.linkHref !== undefined
        && (typeof detail.linkHref !== "string"
          || detail.linkHref.length > 2048
          || !isSafeDetailHref(detail.linkHref)))
  ))) {
    throw new InputError("Product details are invalid.");
  }

  return {
    slug,
    name,
    category,
    priceMinor,
    compareAtPriceMinor,
    description,
    details,
    imageKey,
    active: input.active !== false
  };
}

export function serializeProduct(row) {
  const imageKey = row.image_key || "";
  const icon = imageKey.startsWith("pictures/")
    ? `/${imageKey.split("/").map(encodeURIComponent).join("/")}`
    : imageKey
      ? `/api/images/${encodeURIComponent(imageKey)}`
      : "";

  return {
    slug: row.slug,
    name: row.name,
    category: row.category,
    price: row.price_minor / 100,
    ...(row.compare_at_price_minor === null ? {} : {
      compareAtPrice: row.compare_at_price_minor / 100
    }),
    icon,
    imageKey,
    description: row.description,
    details: JSON.parse(row.details_json),
    active: row.active === 1,
    sortOrder: row.sort_order,
    ...(Number.isSafeInteger(row.available_stock) ? {
      stockCount: row.available_stock,
      soldOut: row.available_stock === 0
    } : {})
  };
}

export function productValues(product) {
  return [
    product.slug,
    product.name,
    product.category,
    product.priceMinor,
    product.compareAtPriceMinor,
    product.imageKey,
    product.description,
    JSON.stringify(product.details),
    product.active ? 1 : 0
  ];
}
