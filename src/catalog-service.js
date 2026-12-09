const http = require("node:http");
const promClient = require("prom-client");
const { Pool } = require("pg");
const { createHttpMetrics } = require("./http-metrics");

const port = Number(process.env.PORT || 3001);
const metricsRegistry = new promClient.Registry();
promClient.collectDefaultMetrics({ register: metricsRegistry });
const recordHttpMetrics = createHttpMetrics(metricsRegistry, "catalog");
const pool = new Pool({
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || "catalog",
  password: process.env.DB_PASSWORD || "catalog",
  database: process.env.DB_NAME || "collector_catalog",
});

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(payload));
}

async function handleApi(request, response, url) {
  if (request.method === "GET" && url.pathname === "/health") {
    return sendJson(response, 200, { status: "ok" });
  }

  if (request.method === "GET" && url.pathname === "/metrics") {
    response.writeHead(200, { "Content-Type": metricsRegistry.contentType });
    return response.end(await metricsRegistry.metrics());
  }

  if (request.method === "GET" && url.pathname === "/api/items") {
    const result = await pool.query(
      "SELECT id, name, category, label, price, icon, description FROM items ORDER BY id",
    );
    return sendJson(response, 200, result.rows);
  }

  const itemMatch = url.pathname.match(/^\/api\/items\/(\d+)$/);
  if (request.method === "GET" && itemMatch) {
    const result = await pool.query(
      "SELECT id, name, category, label, price, icon, description FROM items WHERE id = $1",
      [itemMatch[1]],
    );
    if (!result.rows[0]) {
      return sendJson(response, 404, { error: "Item not found" });
    }
    return sendJson(response, 200, result.rows[0]);
  }

  return sendJson(response, 404, { error: "Route not found" });
}

const server = http.createServer(async (request, response) => {
  recordHttpMetrics(request, response);
  const url = new URL(request.url, "http://localhost");
  try {
    await handleApi(request, response, url);
  } catch (error) {
    console.error("Catalog service error:", error.message);
    if (!response.headersSent) {
      sendJson(response, 503, { error: "Catalog database unavailable" });
    }
  }
});

server.listen(port, () => {
  console.log(`Catalog service listening on port ${port}`);
});
