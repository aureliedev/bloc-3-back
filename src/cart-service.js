const express = require("express");
const promClient = require("prom-client");
const { Pool } = require("pg");
const { createHttpMetrics, sendPrometheusMetrics } = require("./http-metrics");
const { sendJson } = require("./http-response");

const port = Number(process.env.PORT || 3002);
const metricsRegistry = new promClient.Registry();
promClient.collectDefaultMetrics({ register: metricsRegistry });
const recordHttpMetrics = createHttpMetrics(metricsRegistry, "cart");

function readCatalogUrl(value) {
  let url;
  try {
    url = new URL(value || "http://localhost:3001");
  } catch {
    throw new Error("Invalid CATALOG_URL: URL is malformed");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Invalid CATALOG_URL: expected an HTTP(S) URL without credentials");
  }
  return url.origin;
}

const catalogUrl = readCatalogUrl(process.env.CATALOG_URL);
const pool = new Pool({
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || "cart",
  password: process.env.DB_PASSWORD || "cart",
  database: process.env.DB_NAME || "collector_cart",
});

/** Loads an item from the catalog, mapping missing items and upstream failures to HTTP errors. */
async function getCatalogItem(itemId) {
  let response;
  try {
    const itemUrl = new URL(`/api/items/${encodeURIComponent(itemId)}`, catalogUrl);
    response = await fetch(itemUrl, { // NOSONAR - itemId is a validated integer and catalogUrl is allowlisted
      signal: AbortSignal.timeout(3000),
      redirect: "error",
    });
  } catch {
    throw Object.assign(new Error("Catalog service unavailable"), { status: 503 });
  }
  if (response.status === 404) {
    throw Object.assign(new Error("Item not found"), { status: 404 });
  }
  if (!response.ok) {
    throw Object.assign(new Error("Catalog service unavailable"), { status: 503 });
  }
  return response.json();
}

const app = express();
app.disable('x-powered-by');
app.enable("case sensitive routing");
app.enable("strict routing");

app.use((request, response, next) => {
  recordHttpMetrics(request, response);
  next();
});

app.get("/health", (request, response) => {
  sendJson(response, 200, { status: "ok" });
});

app.get("/metrics", async (request, response) => {
  await sendPrometheusMetrics(response, metricsRegistry);
});

app.use((request, response, next) => {
  const userId = request.get("x-user-id");
  if (typeof userId !== "string" || !userId) {
    sendJson(response, 401, { error: "Authentication required" });
    return;
  }
  request.userId = userId;
  next();
});

app.use((request, response, next) => {
  if (request.method === "OPTIONS") {
    sendJson(response, 404, { error: "Route not found" });
    return;
  }
  next();
});

app.get("/api/cart", async (request, response) => {
  const result = await pool.query(
    "SELECT id, item_snapshot FROM cart_lines WHERE user_id = $1 ORDER BY id",
    [request.userId],
  );
  sendJson(
    response,
    200,
    result.rows.map((line) => ({ id: line.id, item: line.item_snapshot })),
  );
});

app.post(
  "/api/cart",
  express.json({ limit: "100kb", strict: false, type: () => true }),
  async (request, response) => {
    const body = request.body ?? {};
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return sendJson(response, 400, { error: "A valid itemId is required" });
    }
    const itemId = Number(body.itemId);
    if (!Number.isSafeInteger(itemId) || itemId < 1) {
      return sendJson(response, 400, { error: "A valid itemId is required" });
    }

    const item = await getCatalogItem(itemId);
    // Keep the item details as they were when added, even if the catalog later changes.
    const result = await pool.query(
      `INSERT INTO cart_lines (user_id, item_id, item_snapshot)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [request.userId, item.id, item],
    );
    return sendJson(response, 201, { id: result.rows[0].id, item });
  },
);

app.delete("/api/cart/:lineId", async (request, response) => {
  if (!/^\d+$/.test(request.params.lineId)) {
    return sendJson(response, 404, { error: "Route not found" });
  }

  const result = await pool.query(
    "DELETE FROM cart_lines WHERE id = $1 AND user_id = $2",
    [request.params.lineId, request.userId],
  );
  if (result.rowCount === 0) {
    return sendJson(response, 404, { error: "Cart line not found" });
  }
  response.writeHead(204);
  return response.end();
});

app.delete("/api/cart", async (request, response) => {
  await pool.query("DELETE FROM cart_lines WHERE user_id = $1", [request.userId]);
  response.writeHead(204);
  response.end();
});

app.use((request, response) => {
  return sendJson(response, 404, { error: "Route not found" });
});

app.use((error, request, response, next) => {
  console.error("Cart service error:", error.message);
  if (response.headersSent) {
    return next(error);
  }

  if (error.type === "entity.parse.failed") {
    return sendJson(response, 400, { error: "Invalid JSON body" });
  }
  if (error.type === "entity.too.large") {
    return sendJson(response, 413, { error: "Request body too large" });
  }
  sendJson(response, error.status || 503, {
    error: error.status ? error.message : "Cart service unavailable",
  });
});

if (require.main === module) {
  app.listen(port, () => {
    console.log(`Cart service listening on port ${port}`);
  });
}

module.exports = { app, pool };
