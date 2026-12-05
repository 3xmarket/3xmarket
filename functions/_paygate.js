import { jsonResponse } from "./_shared.js";

const CALLBACK_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAsSTZxO5ze2B2QdkfYUuI
1KgBKcwuKfYq35ktaJFH0m3EfUQhn+6qgTsYHedF/49uFm6UP20tm3/mhwVfcTIa
vdfZhBtcQhyRAa4RDvHlrobZ0y/no99uPqOMLwOCgSRE6LPOpz2hOBM0/p1MX9UV
NiR7XuWDP+JPWEaI0agBK0hEzaEC1foyHv+QgjrM4Mt/1oXl0PDFbP5hVIg6rc7j
q8c4+cyC/iEPWraWnFipBDHA01svSkUoAB8WxlFDwaJ2dh5k1hRlYH2fbZOaGqIh
g1Vxb9qrSEEAZh/PxAtK7NkksvxyPa5eRQpCAyO7LJ2xKOuZ8iFJnI4+iJ76IHRR
TwIDAQAB
-----END PUBLIC KEY-----`;

export function getPayGateConfig(env) {
  const apiEndpoint = typeof env.PAYGATE_API_ENDPOINT === "string"
    ? env.PAYGATE_API_ENDPOINT.trim().replace(/\/+$/, "")
    : "";
  const checkoutDomain = typeof env.PAYGATE_CHECKOUT_DOMAIN === "string"
    ? env.PAYGATE_CHECKOUT_DOMAIN.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "")
    : "";
  const payoutWallet = typeof env.PAYGATE_PAYOUT_WALLET === "string"
    ? env.PAYGATE_PAYOUT_WALLET.trim()
    : "";
  const siteOrigin = typeof env.PAYGATE_SITE_ORIGIN === "string"
    ? env.PAYGATE_SITE_ORIGIN.trim().replace(/\/+$/, "")
    : "https://3xmarket.shop";

  let apiUrl;
  let siteUrl;
  try {
    apiUrl = new URL(apiEndpoint);
    siteUrl = new URL(siteOrigin);
  } catch {
    return null;
  }

  if (apiUrl.protocol !== "https:"
    || !checkoutDomain
    || !/^0x[a-fA-F0-9]{40}$/.test(payoutWallet)
    || siteUrl.protocol !== "https:"
    || ["api.paygate.to", "api.paygate.sbs"].includes(apiUrl.hostname)
    || ["checkout.paygate.to"].includes(checkoutDomain)) {
    return null;
  }

  return {
    apiUrl,
    checkoutDomain,
    payoutWallet,
    siteOrigin: siteUrl.origin
  };
}

export function isPayGateEnabled(env) {
  return env.PAYMENT_DATA_READY === "true" && getPayGateConfig(env) !== null;
}

export function payGateUnavailableResponse() {
  return jsonResponse({
    available: false,
    message: "Betaling er endnu ikke aktiveret. Din kurv er gemt, men der er ikke oprettet nogen ordre."
  }, 503);
}

export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function verifyPayGateCallback(request, env) {
  const signature = request.headers.get("X-PayGate-Signature");
  const keyId = request.headers.get("X-PayGate-Key-Id");
  if (!signature || (keyId && keyId !== "v1")) return false;

  let signatureBytes;
  try {
    signatureBytes = Uint8Array.from(atob(signature), (character) => character.charCodeAt(0));
  } catch {
    return false;
  }

  const pem = typeof env.PAYGATE_CALLBACK_PUBLIC_KEY === "string"
    && env.PAYGATE_CALLBACK_PUBLIC_KEY.includes("BEGIN PUBLIC KEY")
    ? env.PAYGATE_CALLBACK_PUBLIC_KEY
    : CALLBACK_PUBLIC_KEY_PEM;

  const base64 = pem
    .replace(/-----BEGIN PUBLIC KEY-----/g, "")
    .replace(/-----END PUBLIC KEY-----/g, "")
    .replace(/\s+/g, "");
  let der;
  try {
    der = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  } catch {
    return false;
  }

  let publicKey;
  try {
    publicKey = await crypto.subtle.importKey(
      "spki",
      der,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
  } catch {
    return false;
  }

  const requestUrl = new URL(request.url);
  const queryIndex = requestUrl.href.indexOf("?");
  const signedUrl = `${requestUrl.origin}${requestUrl.pathname}${queryIndex === -1 ? "" : requestUrl.href.slice(queryIndex)}`;

  return crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    publicKey,
    signatureBytes,
    new TextEncoder().encode(signedUrl)
  );
}
