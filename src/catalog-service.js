const http = require("node:http");
const promClient = require("prom-client");
const { Pool } = require("pg");
const { createHttpMetrics } = require("./http-metrics");
const { createPriceEventProducer } = require("./price-events");

const port = Number(process.env.PORT || 3001);
const priceEventProducer = createPriceEventProducer();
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

/**
 * Sends a JSON response with the given HTTP status.
 * @param {import("node:http").ServerResponse} response
 * @param {number} status
 * @param {unknown} payload
 */
function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(payload));
}

/**
 * Handles catalog health, metrics, item lookup, and price-update routes.
 * @param {import("node:http").IncomingMessage} request
 * @param {import("node:http").ServerResponse} response
 * @param {URL} url
 */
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

  const priceMatch = url.pathname.match(/^\/api\/items\/(\d+)\/price$/);
  if (request.method === "PUT" && priceMatch) {
    const price = url.searchParams.get("price");
    const newPrice = price === null ? NaN : Number(price);
    if (
      price === null ||
      price.trim() === "" ||
      !Number.isFinite(newPrice) ||
      newPrice < 0 ||
      Math.round(newPrice * 100) / 100 !== newPrice
    ) {
      return sendJson(response, 400, { error: "A non-negative price with at most two decimals is required" });
    }

    const client = await pool.connect();
    try {
      // Serialize price updates while reading the previous price for the event.
      await client.query("BEGIN");
      const currentItem = await client.query(
        "SELECT id, price FROM items WHERE id = $1 FOR UPDATE",
        [priceMatch[1]],
      );
      if (!currentItem.rows[0]) {
        await client.query("ROLLBACK");
        return sendJson(response, 404, { error: "Item not found" });
      }

      const previousPrice = Number(currentItem.rows[0].price);
      const result = await client.query(
        `UPDATE items
         SET price = $1
         WHERE id = $2
         RETURNING id, name, category, label, price, icon, description`,
        [newPrice, priceMatch[1]],
      );
      const item = result.rows[0];

      if (previousPrice !== newPrice) {
        await priceEventProducer.publish({
          eventType: "item.price-changed",
          itemId: item.id,
          previousPrice: previousPrice.toFixed(2),
          newPrice: newPrice.toFixed(2),
        });
      }
      await client.query("COMMIT");
      return sendJson(response, 200, item);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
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
      sendJson(response, error.status || 503, {
        error: error.status ? error.message : "Catalog service unavailable",
      });
    }
  }
});

server.listen(port, () => {
  console.log(`Catalog service listening on port ${port}`);
});
