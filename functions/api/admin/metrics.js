import { jsonResponse, requireAdminAccess } from "../../_shared.js";

const r2StorageLimitBytes = 10 * 1_000_000_000;
const r2ClassALimit = 1_000_000;
const r2ClassBLimit = 10_000_000;
const workersDailyRequestLimit = 100_000;
const profitPerItemMinor = 1_800;

const visitorQuery = `query MonthlyVisitors($zoneTag: string!, $start: Time!, $end: Time!) {
  viewer {
    zones(filter: { zoneTag: $zoneTag }) {
      httpRequests1mGroups(
        limit: 1
        filter: { datetime_geq: $start, datetime_lt: $end }
      ) {
        uniq { uniques }
      }
    }
  }
}`;

const r2Query = `query R2Usage(
  $accountTag: string!
  $start: Time!
  $end: Time!
) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      r2StorageAdaptiveGroups(
        limit: 1
        filter: {
          datetime_geq: $start
          datetime_leq: $end
        }
        orderBy: [datetime_DESC]
      ) {
        max { objectCount uploadCount payloadSize metadataSize }
        dimensions { datetime }
      }
      r2OperationsAdaptiveGroups(
        limit: 10000
        filter: {
          datetime_geq: $start
          datetime_leq: $end
        }
      ) {
        sum { requests }
        dimensions { actionType }
      }
    }
  }
}`;

const workersQuery = `query MonthlyWorkerUsage(
  $accountTag: string!
  $scriptName: string!
  $start: Time!
  $end: Time!
) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      workersInvocationsAdaptive(
        limit: 10000
        filter: {
          scriptName: $scriptName
          datetime_geq: $start
          datetime_leq: $end
        }
      ) {
        sum { requests }
        dimensions { datetime }
      }
    }
  }
}`;

const classAOperations = new Set([
  "ListBuckets",
  "PutBucket",
  "ListObjects",
  "PutObject",
  "CopyObject",
  "CompleteMultipartUpload",
  "CreateMultipartUpload",
  "LifecycleStorageTierTransition",
  "ListMultipartUploads",
  "UploadPart",
  "UploadPartCopy",
  "ListParts",
  "PutBucketEncryption",
  "PutBucketCors",
  "PutBucketLifecycleConfiguration"
]);

const classBOperations = new Set([
  "HeadBucket",
  "HeadObject",
  "GetObject",
  "UsageSummary",
  "GetBucketEncryption",
  "GetBucketLocation",
  "GetBucketCors",
  "GetBucketLifecycleConfiguration"
]);

const freeOperations = new Set([
  "DeleteObject",
  "DeleteBucket",
  "AbortMultipartUpload"
]);

function selectedMonth(request) {
  const requested = new URL(request.url).searchParams.get("month");
  const currentMonth = new Date().toISOString().slice(0, 7);
  const month = requested || currentMonth;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month > currentMonth) return null;

  const [year, monthNumber] = month.split("-").map(Number);
  if (year < 2000) return null;
  const start = `${month}-01T00:00:00.000Z`;
  const end = new Date(Date.UTC(year, monthNumber, 1));
  const endOfMonth = end.getTime() - 1;
  return {
    month,
    start,
    endExclusive: end.toISOString(),
    end: new Date(Math.min(endOfMonth, Date.now())).toISOString()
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
  if (!response.ok || !result || typeof result !== "object" || result.errors?.length) {
    throw new Error("Cloudflare Analytics rejected the usage request.");
  }
  return result.data;
}

async function loadVisitors(dates, env) {
  if (!env.CLOUDFLARE_API_TOKEN || !env.CLOUDFLARE_ZONE_ID) {
    return unavailable("Configure the analytics API token and zone ID.");
  }
  const data = await postGraphql(visitorQuery, {
    zoneTag: env.CLOUDFLARE_ZONE_ID,
    start: dates.start,
    end: dates.endExclusive
  }, env.CLOUDFLARE_API_TOKEN);
  const groups = data?.viewer?.zones?.[0]?.httpRequests1mGroups;
  if (!Array.isArray(groups) || groups.length > 1) {
    throw new Error("Cloudflare returned an unexpected visitor report.");
  }
  const count = groups.length === 0 ? 0 : groups[0]?.uniq?.uniques;
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error("Cloudflare returned an invalid visitor count.");
  }
  return { available: true, count };
}

async function loadR2Usage(dates, env) {
  if (!env.CLOUDFLARE_API_TOKEN || !env.CLOUDFLARE_ACCOUNT_ID) {
    return unavailable("Configure the account ID and read-only Cloudflare API token.");
  }
  if (Date.now() - Date.parse(dates.start) > 31 * 24 * 60 * 60 * 1000) {
    return unavailable("R2 analytics is only available for the latest 31 days.");
  }

  const data = await postGraphql(r2Query, {
    accountTag: env.CLOUDFLARE_ACCOUNT_ID,
    start: dates.start,
    end: dates.end
  }, env.CLOUDFLARE_API_TOKEN);
  const account = data?.viewer?.accounts?.[0];
  const storageGroups = account?.r2StorageAdaptiveGroups;
  const operationGroups = account?.r2OperationsAdaptiveGroups;
  if (!Array.isArray(storageGroups) || !Array.isArray(operationGroups) || operationGroups.length >= 10000) {
    throw new Error("Cloudflare returned an unexpected R2 usage report.");
  }

  let storage = unavailable("Cloudflare has not returned a storage snapshot for this period.");
  if (storageGroups.length === 1) {
    const values = storageGroups[0].max;
    const payloadBytes = values?.payloadSize;
    const metadataBytes = values?.metadataSize;
    const objectCount = values?.objectCount;
    if (
      !Number.isSafeInteger(payloadBytes) || payloadBytes < 0
      || !Number.isSafeInteger(metadataBytes) || metadataBytes < 0
      || !Number.isSafeInteger(objectCount) || objectCount < 0
    ) {
      throw new Error("Cloudflare returned invalid R2 storage values.");
    }
    const bytes = payloadBytes + metadataBytes;
    if (!Number.isSafeInteger(bytes)) {
      throw new Error("Cloudflare returned an unsafe R2 storage total.");
    }
    storage = {
      available: true,
      bytes,
      payloadBytes,
      metadataBytes,
      objectCount,
      freeLimitBytes: r2StorageLimitBytes,
      percentUsed: Math.min(100, bytes / r2StorageLimitBytes * 100)
    };
  }

  let classARequests = 0;
  let classBRequests = 0;
  const unclassifiedOperations = [];
  for (const group of operationGroups) {
    const action = group?.dimensions?.actionType;
    const requests = group?.sum?.requests;
    if (typeof action !== "string" || !Number.isSafeInteger(requests) || requests < 0) {
      throw new Error("Cloudflare returned invalid R2 operation values.");
    }
    if (classAOperations.has(action)) classARequests += requests;
    else if (classBOperations.has(action)) classBRequests += requests;
    else if (freeOperations.has(action)) continue;
    else unclassifiedOperations.push(action);
  }

  const operations = unclassifiedOperations.length
    ? unavailable("Cloudflare returned operation types that cannot yet be classified.")
    : {
      available: true,
      classARequests,
      classALimit: r2ClassALimit,
      classAPercentUsed: Math.min(100, classARequests / r2ClassALimit * 100),
      classBRequests,
      classBLimit: r2ClassBLimit,
      classBPercentUsed: Math.min(100, classBRequests / r2ClassBLimit * 100)
    };

  return { available: storage.available || operations.available, storage, operations };
}

async function loadWorkersUsage(dates, env) {
  if (!env.CLOUDFLARE_API_TOKEN || !env.CLOUDFLARE_ACCOUNT_ID || !env.CLOUDFLARE_WORKER_SCRIPT_NAME) {
    return unavailable("Configure the account ID, Pages Functions script name, and read-only API token.");
  }
  const earliestAvailable = new Date();
  earliestAvailable.setUTCMonth(earliestAvailable.getUTCMonth() - 3);
  if (Date.parse(dates.start) < earliestAvailable.getTime()) {
    return unavailable("Workers Analytics only retains a limited recent history.");
  }
  const data = await postGraphql(workersQuery, {
    accountTag: env.CLOUDFLARE_ACCOUNT_ID,
    scriptName: env.CLOUDFLARE_WORKER_SCRIPT_NAME,
    start: dates.start,
    end: dates.end
  }, env.CLOUDFLARE_API_TOKEN);
  const groups = data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive;
  if (!Array.isArray(groups) || groups.length >= 10000) {
    throw new Error("Cloudflare returned an incomplete Workers usage report.");
  }

  const dailyRequests = new Map();
  let totalRequests = 0;
  for (const group of groups) {
    const requests = group?.sum?.requests;
    const datetime = group?.dimensions?.datetime;
    if (!Number.isSafeInteger(requests) || requests < 0 || typeof datetime !== "string") {
      throw new Error("Cloudflare returned invalid Workers request values.");
    }
    const date = datetime.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new Error("Cloudflare returned an invalid Workers usage date.");
    }
    totalRequests += requests;
    if (!Number.isSafeInteger(totalRequests)) {
      throw new Error("Cloudflare returned an unsafe Workers request total.");
    }
    dailyRequests.set(date, (dailyRequests.get(date) || 0) + requests);
  }
  const peak = [...dailyRequests.entries()].sort((left, right) => right[1] - left[1])[0];
  const peakDailyRequests = peak?.[1] || 0;
  return {
    available: true,
    totalRequests,
    peakDate: peak?.[0] || null,
    peakDailyRequests,
    dailyLimit: workersDailyRequestLimit,
    peakDailyPercentUsed: Math.min(100, peakDailyRequests / workersDailyRequestLimit * 100)
  };
}

async function loadPagesDeployments(dates, env) {
  if (!env.CLOUDFLARE_API_TOKEN || !env.CLOUDFLARE_ACCOUNT_ID) {
    return unavailable("Configure the account ID and read-only Cloudflare API token.");
  }
  const projectName = env.CLOUDFLARE_PAGES_PROJECT_NAME || "3x-market";
  let deployments = 0;
  let historyComplete = false;

  for (let page = 1; page <= 20; page += 1) {
    const url = new URL(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}`
      + `/pages/projects/${encodeURIComponent(projectName)}/deployments`
    );
    url.searchParams.set("page", String(page));
    url.searchParams.set("per_page", "100");
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` }
    });
    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error("Cloudflare Pages returned invalid deployment data.");
    }
    if (!response.ok || !Array.isArray(result?.result)) {
      throw new Error("Cloudflare Pages rejected the deployment request.");
    }
    if (result.result.length === 0) {
      historyComplete = true;
      break;
    }

    for (const deployment of result.result) {
      const createdOn = Date.parse(deployment.created_on);
      if (!Number.isFinite(createdOn)) {
        throw new Error("Cloudflare returned a deployment without a valid creation date.");
      }
      if (createdOn >= Date.parse(dates.start) && createdOn < Date.parse(dates.endExclusive)) {
        deployments += 1;
      }
    }
    const totalPages = result.result_info?.total_pages;
    if (Number.isSafeInteger(totalPages) && totalPages > 20) {
      return unavailable("The deployment history is too large to count reliably.");
    }
    if ((Number.isSafeInteger(totalPages) && page >= totalPages) || result.result.length < 100) {
      historyComplete = true;
      break;
    }
  }

  if (!historyComplete) {
    return unavailable("The deployment history is too large to count reliably.");
  }
  return {
    available: true,
    deployments,
    note: "Deployments are shown; this is not an exact count of failed or retried builds."
  };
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
    return unavailable(`${label} could not be loaded. Check Cloudflare configuration and try again.`);
  }
}

export async function onRequestGet({ request, env }) {
  const accessError = await requireAdminAccess(request, env);
  if (accessError) return accessError;

  const dates = selectedMonth(request);
  if (!dates) return jsonResponse({ error: "Choose a valid current or past calendar month." }, 400);

  const [visitors, r2, workers, pages, sales] = await Promise.all([
    loadMetric("monthly visitor data", () => loadVisitors(dates, env)),
    loadMetric("R2 usage", () => loadR2Usage(dates, env)),
    loadMetric("Workers usage", () => loadWorkersUsage(dates, env)),
    loadMetric("Pages deployment data", () => loadPagesDeployments(dates, env)),
    loadMetric("paid order data", () => loadSales(dates, env))
  ]);
  return jsonResponse({ month: dates.month, visitors, r2, workers, pages, sales });
}
