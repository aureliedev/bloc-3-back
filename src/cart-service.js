const http = require("node:http");
const promClient = require("prom-client");
const { Pool } = require("pg");
const { createHttpMetrics } = require("./http-metrics");

const port = Number(process.env.PORT || 3002);
const metricsRegistry = new promClient.Registry();
promClient.collectDefaultMetrics({ register: metricsRegistry });
const recordHttpMetrics = createHttpMetrics(metricsRegistry, "cart");
const catalogUrl = process.env.CATALOG_URL || "http://localhost:3001";
const pool = new Pool({
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || "cart",
  password: process.env.DB_PASSWORD || "cart",
  database: process.env.DB_NAME || "collector_cart",
});

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(payload));
}

/** Reads a JSON request body, rejecting payloads larger than 16 KiB. */
function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    let rejected = false;
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      if (rejected) return;
      if (Buffer.byteLength(body) + Buffer.byteLength(chunk) > 16_384) {
        rejected = true;
        return reject(Object.assign(new Error("Request body too large"), { status: 413 }));
      }
      body += chunk;
    });
    request.on("end", () => {
      if (rejected) return;
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(Object.assign(new Error("Invalid JSON body"), { status: 400 }));
      }
    });
    request.on("error", (error) => {
      if (!rejected) reject(error);
    });
  });
}

/** Loads an item from the catalog, mapping missing items and upstream failures to HTTP errors. */
async function getCatalogItem(itemId) {
  let response;
  try {
    response = await fetch(`${catalogUrl}/api/items/${itemId}`, {
      signal: AbortSignal.timeout(3000),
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

async function handleApi(request, response, url) {
  if (request.method === "GET" && url.pathname === "/health") {
    return sendJson(response, 200, { status: "ok" });
  }

  if (request.method === "GET" && url.pathname === "/metrics") {
    response.writeHead(200, { "Content-Type": metricsRegistry.contentType });
    return response.end(await metricsRegistry.metrics());
  }

  const userId = request.headers["x-user-id"];
  if (typeof userId !== "string" || !userId) {
    return sendJson(response, 401, { error: "Authentication required" });
  }

  if (request.method === "GET" && url.pathname === "/api/cart") {
    const result = await pool.query(
      "SELECT id, item_snapshot FROM cart_lines WHERE user_id = $1 ORDER BY id",
      [userId],
    );
    return sendJson(
      response,
      200,
      result.rows.map((line) => ({ id: line.id, item: line.item_snapshot })),
    );
  }

  if (request.method === "POST" && url.pathname === "/api/cart") {
    const body = await readJson(request);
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
      [userId, item.id, item],
    );
    return sendJson(response, 201, { id: result.rows[0].id, item });
  }

  const lineMatch = url.pathname.match(/^\/api\/cart\/(\d+)$/);
  if (request.method === "DELETE" && lineMatch) {
    const result = await pool.query(
      "DELETE FROM cart_lines WHERE id = $1 AND user_id = $2",
      [lineMatch[1], userId],
    );
    if (result.rowCount === 0) {
      return sendJson(response, 404, { error: "Cart line not found" });
    }
    response.writeHead(204);
    return response.end();
  }

  if (request.method === "DELETE" && url.pathname === "/api/cart") {
    await pool.query("DELETE FROM cart_lines WHERE user_id = $1", [userId]);
    response.writeHead(204);
    return response.end();
  }

  return sendJson(response, 404, { error: "Route not found" });
}

const server = http.createServer(async (request, response) => {
  recordHttpMetrics(request, response);
  const url = new URL(request.url, "http://localhost");
  try {
    await handleApi(request, response, url);
  } catch (error) {
    console.error("Cart service error:", error.message);
    if (!response.headersSent) {
      sendJson(response, error.status || 503, {
        error: error.status ? error.message : "Cart service unavailable",
      });
    }
  }
});

server.listen(port, () => {
  console.log(`Cart service listening on port ${port}`);
});
