const http = require("node:http");
const promClient = require("prom-client");
const { authenticate, AuthenticationError } = require("./keycloak");
const { createHttpMetrics } = require("./http-metrics");

const port = Number(process.env.PORT || 3000);
const metricsRegistry = new promClient.Registry();
promClient.collectDefaultMetrics({ register: metricsRegistry });
const recordHttpMetrics = createHttpMetrics(metricsRegistry, "gateway");
const catalogUrl = process.env.CATALOG_URL || "http://localhost:3001";
const cartUrl = process.env.CART_URL || "http://localhost:3002";
const allowedOrigins = (process.env.CORS_ORIGIN || "http://localhost:5173")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(payload));
}

function applyCors(request, response) {
  const origin = request.headers.origin;
  if (origin && allowedOrigins.includes(origin)) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
  }
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
}

async function proxy(request, response, target, userId) {
  const headers = {};
  if (request.headers["content-type"]) {
    headers["content-type"] = request.headers["content-type"];
  }
  if (userId) {
    headers["x-user-id"] = userId;
  }

  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  let body;
  if (hasBody) {
    const chunks = [];
    for await (const chunk of request) {
      chunks.push(chunk);
    }
    body = Buffer.concat(chunks);
  }

  let upstream;
  try {
    upstream = await fetch(`${target}${request.url}`, {
      method: request.method,
      headers,
      body,
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    return sendJson(response, 503, { error: "Backend service unavailable" });
  }

  response.writeHead(upstream.status, {
    ...(upstream.headers.get("content-type") && {
      "Content-Type": upstream.headers.get("content-type"),
    }),
  });
  response.end(Buffer.from(await upstream.arrayBuffer()));
}

const server = http.createServer(async (request, response) => {
  recordHttpMetrics(request, response);
  applyCors(request, response);
  if (request.method === "OPTIONS") {
    response.writeHead(204);
    return response.end();
  }

  const url = new URL(request.url, "http://localhost");
  try {
    if (url.pathname === "/metrics" && request.method === "GET") {
      response.writeHead(200, { "Content-Type": metricsRegistry.contentType });
      return response.end(await metricsRegistry.metrics());
    }
    if (url.pathname === "/api/health" && request.method === "GET") {
      return sendJson(response, 200, { status: "ok" });
    }
    if (url.pathname === "/api/items" || url.pathname.startsWith("/api/items/")) {
      return await proxy(request, response, catalogUrl);
    }
    if (url.pathname === "/api/cart" || url.pathname.startsWith("/api/cart/")) {
      const userId = await authenticate(request);
      return await proxy(request, response, cartUrl, userId);
    }
    return sendJson(response, 404, { error: "Route not found" });
  } catch (error) {
    if (error instanceof AuthenticationError) {
      return sendJson(response, error.status, { error: error.message });
    }
    console.error("API gateway error:", error.message);
    if (!response.headersSent) {
      sendJson(response, 500, { error: "Internal server error" });
    }
  }
});

server.listen(port, () => {
  console.log(`API gateway listening on port ${port}`);
});
