import { generateKeyPairSync, sign } from "node:crypto";

export const accessTeamDomain = "https://test.cloudflareaccess.com";
export const accessAudience = "test-admin-audience";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = {
  ...publicKey.export({ format: "jwk" }),
  kid: "test-access-key",
  alg: "RS256",
  use: "sig"
};

function base64Url(value) {
  return Buffer.from(value).toString("base64url");
}

export function createAccessToken(claims = {}) {
  const header = base64Url(JSON.stringify({ alg: "RS256", kid: jwk.kid, typ: "JWT" }));
  const payload = base64Url(JSON.stringify({
    iss: accessTeamDomain,
    aud: [accessAudience],
    exp: Math.floor(Date.now() / 1000) + 60,
    ...claims
  }));
  const unsigned = `${header}.${payload}`;
  const signature = sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url");
  return `${unsigned}.${signature}`;
}

export function authorizedRequest(url, init = {}, claims) {
  const headers = new Headers(init.headers);
  headers.set("cf-access-jwt-assertion", createAccessToken(claims));
  return new Request(url, { ...init, headers });
}

export function accessEnvironment(extra = {}) {
  return {
    CF_ACCESS_TEAM_DOMAIN: accessTeamDomain,
    CF_ACCESS_AUD: accessAudience,
    ...extra
  };
}

export async function withAccessFetch(fetchMock, operation) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    if (url.href === `${accessTeamDomain}/cdn-cgi/access/certs`) {
      return new Response(JSON.stringify({ keys: [jwk] }), {
        headers: { "Content-Type": "application/json" }
      });
    }
    return fetchMock(input, init);
  };
  try {
    return await operation();
  } finally {
    globalThis.fetch = originalFetch;
  }
}
