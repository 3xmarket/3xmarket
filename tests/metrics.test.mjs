import test from "node:test";
import assert from "node:assert/strict";
import { onRequestGet } from "../functions/api/admin/metrics.js";
import {
  accessEnvironment,
  authorizedRequest,
  withAccessFetch
} from "./helpers/access.mjs";

function currentCalendarMonth() {
  return new Date().toISOString().slice(0, 7);
}

function previousCalendarMonth() {
  const date = new Date();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - 1);
  return date.toISOString().slice(0, 7);
}

function graphqlResult(requestBody) {
  if (requestBody.query.includes("MonthlyVisitors")) {
    return {
      data: {
        viewer: {
          zones: [{
            httpRequests1dGroups: [{ uniq: { uniques: 18 } }]
          }]
        }
      }
    };
  }
  throw new Error("Unexpected GraphQL query.");
}

test("monthly visitor metrics remain explicit until the payment integration exists", async () => {
  const month = currentCalendarMonth();
  const request = authorizedRequest(
    `https://shop.example/api/admin/metrics?month=${month}`
  );
  const response = await withAccessFetch(async (url, options) => {
    assert.equal(url, "https://api.cloudflare.com/client/v4/graphql");
    const body = JSON.parse(options.body);
    assert.match(body.query, /uniq \{ uniques \}/);
    assert.match(body.query, /httpRequests1dGroups/);
    assert.match(body.query, /date_geq: \$start, date_leq: \$end/);
    assert.match(body.query, /limit: 1000/);
    assert.doesNotMatch(body.query, /requestSource/);
    assert.equal(body.variables.start, `${month}-01`);
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(body.variables.end));
    assert.ok(body.variables.end >= body.variables.start);
    assert.ok(body.variables.end <= new Date().toISOString().slice(0, 10));
    return new Response(JSON.stringify(graphqlResult(body)));
  }, () => onRequestGet({
    request,
    env: accessEnvironment({
      CLOUDFLARE_ZONE_ID: "zone-id",
      CLOUDFLARE_API_TOKEN: "test-token"
    })
  }));
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.equal(result.month, month);
  assert.deepEqual(Object.keys(result), ["month", "visitors", "sales"]);
  assert.equal(result.visitors.count, 18);
  assert.equal(result.sales.available, false);
});

test("monthly visitor failures include Cloudflare details without exposing the API token", async () => {
  const request = authorizedRequest(
    `https://shop.example/api/admin/metrics?month=${currentCalendarMonth()}`
  );
  const response = await withAccessFetch(async (_url, options) => {
    assert.equal(options.headers.Authorization, "Bearer test-token");
    return new Response(JSON.stringify({
      errors: [{
        message: "Access denied for token test-token: missing Zone Analytics Read permission."
      }]
    }));
  }, () => onRequestGet({
    request,
    env: accessEnvironment({
      CLOUDFLARE_ZONE_ID: "zone-id",
      CLOUDFLARE_API_TOKEN: "test-token"
    })
  }));
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.equal(result.visitors.available, false);
  assert.match(result.visitors.message, /missing Zone Analytics Read permission/);
  assert.equal(result.visitors.message.includes("test-token"), false);
});

test("verified paid orders use the fixed per-item profit assumption", async () => {
  const request = authorizedRequest(
    `https://shop.example/api/admin/metrics?month=${currentCalendarMonth()}`
  );
  let boundValues;
  const DB = {
    prepare(sql) {
      assert.match(sql, /COUNT\(DISTINCT buyer_ref\)/);
      return {
        bind(...values) {
          boundValues = values;
          return {
            first: async () => ({
              buyers: 2,
              orders: 3,
              revenue_minor: 12_500,
              items_sold: 4
            })
          };
        }
      };
    }
  };
  const response = await withAccessFetch(async () => {
    throw new Error("Cloudflare metrics should not be requested without credentials.");
  }, () => onRequestGet({
    request,
    env: accessEnvironment({ DB, PAYMENT_DATA_READY: "true" })
  }));
  const result = await response.json();

  assert.equal(result.sales.available, true);
  assert.equal(result.sales.buyers, 2);
  assert.equal(result.sales.orders, 3);
  assert.equal(result.sales.revenueMinor, 12_500);
  assert.equal(result.sales.itemsSold, 4);
  assert.equal(result.sales.estimatedProfitMinor, 7_200);
  assert.equal(result.sales.profitPerItemMinor, 1_800);
  assert.equal(boundValues.length, 4);
});

test("metrics return unavailable states when Cloudflare is not configured", async () => {
  const request = authorizedRequest(
    `https://shop.example/api/admin/metrics?month=${previousCalendarMonth()}`
  );
  const response = await withAccessFetch(async () => {
    throw new Error("Cloudflare should not be requested without credentials.");
  }, () => onRequestGet({ request, env: accessEnvironment() }));
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(result), ["month", "visitors", "sales"]);
  assert.equal(result.visitors.available, false);
  assert.equal(result.sales.available, false);
});

test("metrics reject future month selections", async () => {
  const futureMonth = new Date();
  futureMonth.setUTCMonth(futureMonth.getUTCMonth() + 1);
  const month = futureMonth.toISOString().slice(0, 7);
  const request = authorizedRequest(`https://shop.example/api/admin/metrics?month=${month}`);
  const response = await withAccessFetch(
    async () => { throw new Error("Unexpected outgoing request."); },
    () => onRequestGet({ request, env: accessEnvironment() })
  );

  assert.equal(response.status, 400);
});
