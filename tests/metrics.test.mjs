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
            httpRequests1mGroups: [{ uniq: { uniques: 18 } }]
          }]
        }
      }
    };
  }
  if (requestBody.query.includes("R2Usage")) {
    return {
      data: {
        viewer: {
          accounts: [{
            r2StorageAdaptiveGroups: [{
              max: {
                objectCount: 8,
                uploadCount: 0,
                payloadSize: 1_000_000_000,
                metadataSize: 20_000_000
              },
              dimensions: { datetime: `${currentCalendarMonth()}-03T00:00:00Z` }
            }],
            r2OperationsAdaptiveGroups: [
              { sum: { requests: 45 }, dimensions: { actionType: "ListObjects" } },
              { sum: { requests: 250 }, dimensions: { actionType: "GetObject" } },
              { sum: { requests: 2 }, dimensions: { actionType: "DeleteObject" } }
            ]
          }]
        }
      }
    };
  }
  if (requestBody.query.includes("MonthlyWorkerUsage")) {
    return {
      data: {
        viewer: {
          accounts: [{
            workersInvocationsAdaptive: [
              { sum: { requests: 7 }, dimensions: { datetime: `${currentCalendarMonth()}-01T10:00:00Z` } },
              { sum: { requests: 11 }, dimensions: { datetime: `${currentCalendarMonth()}-02T10:00:00Z` } }
            ]
          }]
        }
      }
    };
  }
  throw new Error("Unexpected GraphQL query.");
}

test("monthly visitor metrics remain explicit until the payment integration exists", async () => {
  const month = previousCalendarMonth();
  const request = authorizedRequest(
    `https://shop.example/api/admin/metrics?month=${month}`
  );
  const response = await withAccessFetch(async (url, options) => {
    assert.equal(url, "https://api.cloudflare.com/client/v4/graphql");
    const body = JSON.parse(options.body);
    assert.match(body.query, /uniq \{ uniques \}/);
    assert.match(body.query, /httpRequests1mGroups/);
    assert.match(body.query, /datetime_geq: \$start, datetime_lt: \$end/);
    assert.equal(body.variables.start, `${month}-01T00:00:00.000Z`);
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
  assert.equal(result.visitors.count, 18);
  assert.equal(result.sales.available, false);
});

test("current month reports R2 storage, operations, Workers peak day and Pages deployments", async () => {
  const month = currentCalendarMonth();
  const request = authorizedRequest(
    `https://shop.example/api/admin/metrics?month=${month}`
  );
  const response = await withAccessFetch(async (input, options) => {
    const url = new URL(input);
    if (url.hostname === "api.cloudflare.com" && url.pathname.endsWith("/graphql")) {
      return new Response(JSON.stringify(graphqlResult(JSON.parse(options.body))));
    }
    if (url.pathname.endsWith("/pages/projects/shop/deployments")) {
      return new Response(JSON.stringify({
        result: [{ created_on: `${month}-02T12:00:00.000Z` }]
      }));
    }
    throw new Error(`Unexpected outgoing request: ${url}`);
  }, () => onRequestGet({
    request,
    env: accessEnvironment({
      CLOUDFLARE_API_TOKEN: "test-token",
      CLOUDFLARE_ACCOUNT_ID: "account-id",
      CLOUDFLARE_ZONE_ID: "zone-id",
      CLOUDFLARE_WORKER_SCRIPT_NAME: "shop",
      CLOUDFLARE_PAGES_PROJECT_NAME: "shop"
    })
  }));
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.equal(result.r2.storage.bytes, 1_020_000_000);
  assert.equal(result.r2.storage.objectCount, 8);
  assert.equal(result.r2.operations.classARequests, 45);
  assert.equal(result.r2.operations.classBRequests, 250);
  assert.equal(result.workers.totalRequests, 18);
  assert.equal(result.workers.peakDailyRequests, 11);
  assert.equal(result.pages.deployments, 1);
  assert.equal(result.sales.available, false);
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
  assert.equal(result.visitors.available, false);
  assert.equal(result.r2.available, false);
  assert.equal(result.workers.available, false);
  assert.equal(result.pages.available, false);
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
