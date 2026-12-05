const paygateCallbackKeys = {
  v1: `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAsSTZxO5ze2B2QdkfYUuI
1KgBKcwuKfYq35ktaJFH0m3EfUQhn+6qgTsYHedF/49uFm6UP20tm3/mhwVfcTIa
vdfZhBtcQhyRAa4RDvHlrobZ0y/no99uPqOMLwOCgSRE6LPOpz2hOBM0/p1MX9UV
NiR7XuWDP+JPWEaI0agBK0hEzaEC1foyHv+QgjrM4Mt/1oXl0PDFbP5hVIg6rc7j
q8c4+cyC/iEPWraWnFipBDHA01svSkUoAB8WxlFDwaJ2dh5k1hRlYH2fbZOaGqIh
g1Vxb9qrSEEAZh/PxAtK7NkksvxyPa5eRQpCAyO7LJ2xKOuZ8iFJnI4+iJ76IHRR
TwIDAQAB
-----END PUBLIC KEY-----`
};
const unsupportedApiHosts = new Set(["api.paygate.to", "api.paygate.sbs"]);

function isHttpsRoot(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:"
      || url.username
      || url.password
      || url.pathname !== "/"
      || url.search
      || url.hash
    ) return null;
    return url;
  } catch {
    return null;
  }
}

export function getPaygateConfig(env) {
  const apiBase = isHttpsRoot(env.PAYGATE_API_BASE_URL);
  const siteBase = isHttpsRoot(env.PUBLIC_SITE_URL);
  const checkoutDomain = typeof env.PAYGATE_CHECKOUT_DOMAIN === "string"
    ? env.PAYGATE_CHECKOUT_DOMAIN.trim()
    : "";
  let checkoutUrl;
  try {
    checkoutUrl = new URL(`https://${checkoutDomain}`);
  } catch {
    return null;
  }
  if (
    !apiBase
    || !siteBase
    || unsupportedApiHosts.has(apiBase.hostname)
    || !checkoutDomain
    || checkoutUrl.protocol !== "https:"
    || checkoutUrl.username
    || checkoutUrl.password
    || checkoutUrl.pathname !== "/"
    || checkoutUrl.search
    || checkoutUrl.hash
    || checkoutUrl.hostname !== checkoutDomain
    || checkoutUrl.hostname === "checkout.paygate.to"
    || !/^0x[a-fA-F0-9]{40}$/.test(env.PAYGATE_PAYOUT_ADDRESS || "")
  ) return null;

  return {
    apiBase,
    callbackBase: new URL("/api/paygate/callback", siteBase).href,
    checkoutDomain,
    payoutAddress: env.PAYGATE_PAYOUT_ADDRESS
  };
}

export function convertDkkToEurMinor(totalDkkMinor) {
  if (!Number.isSafeInteger(totalDkkMinor) || totalDkkMinor <= 0) {
    throw new TypeError("DKK amount must be a positive safe integer in minor units.");
  }
  return Math.round(totalDkkMinor / 7.46038);
}

export async function createPaygateWallet(config, callbackUrl) {
  const url = new URL("/control/wallet.php", config.apiBase);
  url.searchParams.set("address", config.payoutAddress);
  url.searchParams.set("callback", callbackUrl);

  let response;
  try {
    response = await fetch(url, { redirect: "error" });
  } catch {
    throw new Error("PayGate wallet request failed.");
  }
  if (!response.ok) throw new Error(`PayGate wallet request failed (HTTP ${response.status}).`);

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("PayGate wallet response was not valid JSON.");
  }
  if (
    typeof result?.address_in !== "string"
    || result.address_in.length > 2048
    || typeof result.polygon_address_in !== "string"
    || !/^0x[a-fA-F0-9]{40}$/.test(result.polygon_address_in)
  ) {
    throw new Error("PayGate returned an invalid payment wallet.");
  }
  return result;
}

export function createStripePaymentUrl(config, addressIn, eurAmount, email) {
  let decodedAddress;
  try {
    decodedAddress = decodeURIComponent(addressIn);
  } catch {
    throw new Error("PayGate returned an invalid encrypted payment address.");
  }
  const url = new URL("/process-payment.php", `https://${config.checkoutDomain}`);
  url.searchParams.set("address", decodedAddress);
  url.searchParams.set("amount", (eurAmount / 100).toFixed(2));
  url.searchParams.set("provider", "stripe");
  url.searchParams.set("email", email);
  url.searchParams.set("currency", "EUR");
  return url.href;
}

function pemBytes(pem) {
  const encoded = pem.replace(/-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----|\s/g, "");
  const binary = atob(encoded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export async function verifyPaygateCallback(request, callbackBase, keys = paygateCallbackKeys) {
  if (typeof callbackBase !== "string") return false;
  const keyId = request.headers.get("X-PayGate-Key-Id");
  const signature = request.headers.get("X-PayGate-Signature");
  const pem = keys[keyId];
  if (typeof pem !== "string" || typeof signature !== "string" || signature.length > 2048) {
    return false;
  }

  let signatureBytes;
  let publicKey;
  try {
    signatureBytes = Uint8Array.from(atob(signature), (character) => character.charCodeAt(0));
    publicKey = await crypto.subtle.importKey(
      "spki",
      pemBytes(pem),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
  } catch {
    return false;
  }

  const rawUrl = request.url;
  const queryStart = rawUrl.indexOf("?");
  const signedUrl = callbackBase + (queryStart < 0 ? "" : rawUrl.slice(queryStart));
  try {
    return await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      publicKey,
      signatureBytes,
      new TextEncoder().encode(signedUrl)
    );
  } catch {
    return false;
  }
}

export function callbackParameter(url, name) {
  const values = new URL(url).searchParams.getAll(name);
  return values.length === 1 ? values[0] : null;
}
