import test from "node:test";
import assert from "node:assert/strict";
import { requireAdminAccess } from "../functions/_shared.js";
import {
  accessEnvironment,
  accessTeamDomain,
  accessAudience,
  createAccessToken,
  withAccessFetch
} from "./helpers/access.mjs";

test("admin access rejects missing configuration and unauthenticated requests", async () => {
  const request = new Request("https://shop.example/api/admin/products");
  const unconfigured = await requireAdminAccess(request, {});
  const unauthenticated = await requireAdminAccess(request, accessEnvironment());

  assert.equal(unconfigured.status, 503);
  assert.equal(unauthenticated.status, 401);
});

test("admin access rejects forged, wrong-audience, and expired JWTs", async () => {
  const validToken = createAccessToken();
  const [header, payload, signature] = validToken.split(".");
  const forgedSignature = `${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;
  const forgedToken = `${header}.${payload}.${forgedSignature}`;
  const invalidTokens = [
    forgedToken,
    `${header}.${payload}.%%%`,
    createAccessToken({ aud: ["another-application"] }),
    createAccessToken({ exp: Math.floor(Date.now() / 1000) - 1 })
  ];

  await withAccessFetch(async () => {
    throw new Error("Unexpected outgoing request.");
  }, async () => {
    for (const token of invalidTokens) {
      const request = new Request("https://shop.example/api/admin/products", {
        headers: { "cf-access-jwt-assertion": token }
      });
      const result = await requireAdminAccess(request, accessEnvironment({
        CF_ACCESS_TEAM_DOMAIN: accessTeamDomain,
        CF_ACCESS_AUD: accessAudience
      }));
      assert.equal(result.status, 401);
    }
  });
});
