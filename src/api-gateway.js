const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const promClient = require("prom-client");
const swaggerUiDist = require("swagger-ui-dist");

const { authenticate, authenticateAdmin, AuthenticationError } = require("./keycloak");
const { createHttpMetrics } = require("./http-metrics");
const openApiDocument = require("./openapi.json");

const DEFAULT_PORT = 3000;
const PROXY_TIMEOUT_MS = 5000;

const SWAGGER_ASSETS = new Map([
  ["swagger-ui.css", "text/css; charset=utf-8"],
  ["swagger-ui-bundle.js", "application/javascript; charset=utf-8"],
  ["swagger-ui-standalone-preset.js", "application/javascript; charset=utf-8"],
]);

function readPort(value) {
  const port = Number(value || DEFAULT_PORT);
  return Number.isInteger(port) && port > 0 ? port : DEFAULT_PORT;
}

function readAllowedOrigins(value) {
  return (value || "http://localhost:5173")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function createConfiguration(environment = process.env) {
  return {
    port: readPort(environment.PORT),
    catalogUrl: (environment.CATALOG_URL || "http://localhost:3001").replace(/\/+$/, ""),
    cartUrl: (environment.CART_URL || "http://localhost:3002").replace(/\/+$/, ""),
    allowedOrigins: readAllowedOrigins(environment.CORS_ORIGIN),
  };
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(payload));
}

function sendResponse(response, status, body, headers = {}) {
  response.writeHead(status, headers);
  response.end(body);
}

function applyCors(request, response, allowedOrigins) {
  const origin = request.headers.origin;
  if (origin && allowedOrigins.includes(origin)) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
  }

  response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
}

async function readRequestBody(request) {
  if (request.method === "GET" || request.method === "HEAD") {
    return undefined;
  }

  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function proxyRequest(request, response, target, userId) {
  const headers = {};

  if (request.headers["content-type"]) {
    headers["content-type"] = request.headers["content-type"];
  }
  if (userId) {
    headers["x-user-id"] = userId;
  }

  let upstream;
  try {
    upstream = await fetch(`${target}${request.url}`, {
      method: request.method,
      headers,
      body: await readRequestBody(request),
      signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
    });
  } catch {
    sendJson(response, 503, { error: "Backend service unavailable" });
    return;
  }

  const upstreamHeaders = {};
  const contentType = upstream.headers.get("content-type");
  if (contentType) {
    upstreamHeaders["Content-Type"] = contentType;
  }

  sendResponse(
    response,
    upstream.status,
    Buffer.from(await upstream.arrayBuffer()),
    upstreamHeaders,
  );
}

function createSwaggerPage() {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Collector.shop API</title>
    <link rel="stylesheet" href="/api/docs/swagger-ui.css">
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="/api/docs/swagger-ui-bundle.js"></script>
    <script src="/api/docs/swagger-ui-standalone-preset.js"></script>
    <script>
      window.onload = () => SwaggerUIBundle({
        url: "/api/openapi.json",
        dom_id: "#swagger-ui",
        deepLinking: true,
        presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
        layout: "StandaloneLayout"
      });
    </script>
  </body>
</html>`;
}

function serveSwaggerAssets() {
  const assetsDirectory = swaggerUiDist.getAbsoluteFSPath();

  return (request, responseForRequest, pathname) => {
    const filename = pathname.slice("/api/docs/".length);
    const contentType = SWAGGER_ASSETS.get(filename);
    if (!contentType) {
      sendJson(responseForRequest, 404, { error: "Swagger asset not found" });
      return;
    }

    const content = fs.readFileSync(path.join(assetsDirectory, filename));
    sendResponse(responseForRequest, 200, content, {
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=3600",
    });
  };
}

function createMetricsHandler(metricsRegistry) {
  return async (request, response) => {
    if (request.method !== "GET") {
      return sendJson(response, 404, { error: "Route not found" });
    }

    sendResponse(response, 200, await metricsRegistry.metrics(), {
      "Content-Type": metricsRegistry.contentType,
    });
  };
}

async function handleRequest({
  request,
  response,
  url,
  configuration,
  metricsHandler,
  swaggerAssetHandler,
}) {
  if (url.pathname === "/metrics") {
    return metricsHandler(request, response);
  }

  if (request.method === "GET" && url.pathname === "/api/docs") {
    sendResponse(response, 302, "", { Location: "/api/docs/" });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/docs/") {
    sendResponse(response, 200, createSwaggerPage(), {
      "Content-Type": "text/html; charset=utf-8",
    });
    return;
  }

  if (request.method === "GET" && url.pathname.startsWith("/api/docs/")) {
    swaggerAssetHandler(request, response, url.pathname);
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/openapi.json") {
    sendJson(response, 200, openApiDocument);
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/health") {
    sendJson(response, 200, { status: "ok" });
    return;
  }

  if (
    request.method === "PUT" &&
    /^\/api\/items\/\d+\/price$/.test(url.pathname)
  ) {
    // Only administrators may change catalog prices.
    const userId = await authenticateAdmin(request);
    await proxyRequest(request, response, configuration.catalogUrl, userId);
    return;
  }

  if (
    url.pathname === "/api/items" ||
    url.pathname.startsWith("/api/items/")
  ) {
    await proxyRequest(request, response, configuration.catalogUrl);
    return;
  }

  if (url.pathname === "/api/cart" || url.pathname.startsWith("/api/cart/")) {
    // The gateway passes the verified identity to the cart service as its user scope.
    const userId = await authenticate(request);
    await proxyRequest(request, response, configuration.cartUrl, userId);
    return;
  }

  sendJson(response, 404, { error: "Route not found" });
}

function createGatewayServer(environment = process.env) {
  const configuration = createConfiguration(environment);
  const metricsRegistry = new promClient.Registry();
  promClient.collectDefaultMetrics({ register: metricsRegistry });

  const recordHttpMetrics = createHttpMetrics(metricsRegistry, "gateway");
  const metricsHandler = createMetricsHandler(metricsRegistry);
  const swaggerAssetHandler = serveSwaggerAssets();

  const server = http.createServer(async (request, response) => {
    recordHttpMetrics(request, response);
    applyCors(request, response, configuration.allowedOrigins);

    if (request.method === "OPTIONS") {
      sendResponse(response, 204, "");
      return;
    }

    const url = new URL(request.url, "http://localhost");
    try {
      await handleRequest({
        request,
        response,
        url,
        configuration,
        metricsHandler,
        swaggerAssetHandler,
      });
    } catch (error) {
      if (error instanceof AuthenticationError) {
        sendJson(response, error.status, { error: error.message });
        return;
      }

      console.error("API gateway error:", error);
      if (!response.headersSent) {
        sendJson(response, 500, { error: "Internal server error" });
      }
    }
  });

  return { server, configuration };
}

if (require.main === module) {
  const { server, configuration } = createGatewayServer();
  server.listen(configuration.port, () => {
    console.log(`API gateway listening on port ${configuration.port}`);
  });
}

module.exports = {
  createGatewayServer,
  createConfiguration,
  handleRequest,
  proxyRequest,
};
