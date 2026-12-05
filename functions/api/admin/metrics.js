import { jsonResponse, requireAdminAccess } from "../../_shared.js";

const profitPerItemMinor = 1_800;

const visitorQuery = `query MonthlyVisitors($zoneTag: string!, $start: Date!, $end: Date!) {
  viewer {
    zones(filter: { zoneTag: $zoneTag }) {
      httpRequests1dGroups(
        limit: 1000
        filter: { date_geq: $start, date_leq: $end }
      ) {
        uniq { uniques }
      }
    }
  }
}`;

function selectedMonth(request) {
  const requested = new URL(request.url).searchParams.get("month");
  const currentMonth = new Date().toISOString().slice(0, 7);
  const month = requested || currentMonth;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month > currentMonth) return null;

  const [year, monthNumber] = month.split("-").map(Number);
  if (year < 2000) return null;
  const start = `${month}-01T00:00:00.000Z`;
  const end = new Date(Date.UTC(year, monthNumber, 1));
  return {
    month,
    start,
    visitorsStart: `${month}-01`,
    endExclusive: end.toISOString(),
    visitorsEnd: new Date(Math.min(end.getTime() - 1, Date.now())).toISOString().slice(0, 10)
  };
}

function unavailable(message) {
  return { available: false, message };
}

async function postGraphql(query, variables, token) {
  const response = await fetch("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ query, variables })
  });

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("Cloudflare Analytics returned invalid JSON.");
  }
  if (!result || typeof result !== "object") {
    throw new Error(`Cloudflare Analytics returned an unexpected response (HTTP ${response.status}).`);
  }
  const errors = Array.isArray(result.errors) ? result.errors : [];
  if (!response.ok || errors.length) {
    const details = errors
      .map((error) => typeof error?.message === "string" ? error.message.trim() : "")
      .filter(Boolean)
      .slice(0, 3)
      .join("; ")
      .replace(/[\r\n\t]+/g, " ")
      .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
      .split(token).join("[redacted]")
      .slice(0, 400);
    throw new Error(details || `Cloudflare Analytics rejected the request (HTTP ${response.status}).`);
  }
  if (!result.data || typeof result.data !== "object") {
    throw new Error("Cloudflare Analytics response did not contain data.");
  }
  return result.data;
}

async function loadVisitors(dates, env) {
  if (!env.CLOUDFLARE_API_TOKEN || !env.CLOUDFLARE_ZONE_ID) {
    return unavailable("Configure the analytics API token and zone ID.");
  }
  const data = await postGraphql(visitorQuery, {
    zoneTag: env.CLOUDFLARE_ZONE_ID,
    start: dates.visitorsStart,
    end: dates.visitorsEnd
  }, env.CLOUDFLARE_API_TOKEN);
  const groups = data?.viewer?.zones?.[0]?.httpRequests1dGroups;
  if (!Array.isArray(groups) || groups.length > 1) {
    throw new Error("Cloudflare returned an unexpected visitor report.");
  }
  let count = 0;
  for (const group of groups) {
    const uniques = group?.uniq?.uniques;
    if (!Number.isSafeInteger(uniques) || uniques < 0) {
      throw new Error("Cloudflare returned an invalid visitor count.");
    }
    count += uniques;
  }
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error("Cloudflare returned an invalid visitor count.");
  }
  return { available: true, count };
}

async function loadSales(dates, env) {
  if (env.PAYMENT_DATA_READY !== "true") {
    return unavailable("Sales reporting will be enabled after verified payment integration is set up.");
  }
  const result = await env.DB.prepare(
    `SELECT
       COUNT(DISTINCT buyer_ref) AS buyers,
       COUNT(*) AS orders,
       COALESCE(SUM(total_minor), 0) AS revenue_minor,
       COALESCE((
         SELECT SUM(order_items.quantity)
         FROM order_items
         INNER JOIN orders AS paid_orders ON paid_orders.id = order_items.order_id
         WHERE paid_orders.status = 'paid'
             AND paid_orders.currency = 'DKK'
           AND paid_orders.paid_at >= ?
           AND paid_orders.paid_at < ?
       ), 0) AS items_sold
     FROM orders
     WHERE status = 'paid'
       AND currency = 'DKK'
       AND paid_at >= ?
       AND paid_at < ?`
  ).bind(dates.start, dates.endExclusive, dates.start, dates.endExclusive).first();

  if (
    !result
    || !Number.isSafeInteger(result.buyers)
    || !Number.isSafeInteger(result.orders)
    || !Number.isSafeInteger(result.revenue_minor)
    || !Number.isSafeInteger(result.items_sold)
    || !Number.isSafeInteger(result.items_sold * profitPerItemMinor)
  ) {
    throw new Error("The paid order report returned invalid values.");
  }
  return {
    available: true,
    buyers: result.buyers,
    orders: result.orders,
    itemsSold: result.items_sold,
    revenueMinor: result.revenue_minor,
    estimatedProfitMinor: result.items_sold * profitPerItemMinor,
    profitPerItemMinor
  };
}

async function loadMetric(label, operation) {
  try {
    return await operation();
  } catch (error) {
    console.error(`Could not load ${label}.`, error);
    const detail = error instanceof Error && error.message
      ? error.message
      : "Check Cloudflare configuration and try again.";
    return unavailable(`${label} could not be loaded. ${detail}`);
  }
}

export async function onRequestGet({ request, env }) {
  const accessError = await requireAdminAccess(request, env);
  if (accessError) return accessError;

  const dates = selectedMonth(request);
  if (!dates) return jsonResponse({ error: "Choose a valid current or past calendar month." }, 400);

  const [visitors, sales] = await Promise.all([
    loadMetric("monthly visitor data", () => loadVisitors(dates, env)),
    loadMetric("paid order data", () => loadSales(dates, env))
  ]);
  return jsonResponse({ month: dates.month, visitors, sales });
}
