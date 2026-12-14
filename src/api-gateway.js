const fs = require("node:fs");
const express = require("express");
const http = require("node:http");
const path = require("node:path");
const promClient = require("prom-client");
const swaggerUiDist = require("swagger-ui-dist");

const { authenticate, authenticateAdmin, AuthenticationError } = require("./keycloak");
const { createHttpMetrics, sendPrometheusMetrics } = require("./http-metrics");
const { sendJson } = require("./http-response");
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

function readServiceUrl(value, fallback, name) {
  const rawValue = value || fallback;
  let url;
  try {
    url = new URL(rawValue);
  } catch {
    throw new Error(`Invalid ${name}: URL is malformed`);
  }

  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error(`Invalid ${name}: expected an HTTP(S) URL without credentials`);
  }

  return url.origin;
}

function createConfiguration(environment = process.env) {
  return {
    port: readPort(environment.PORT),
    catalogUrl: readServiceUrl(environment.CATALOG_URL, "http://localhost:3001", "CATALOG_URL"),
    cartUrl: readServiceUrl(environment.CART_URL, "http://localhost:3002", "CART_URL"),
    allowedOrigins: readAllowedOrigins(environment.CORS_ORIGIN),
  };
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

function prepareProxyRequest(request, response, next) {
  const headers = {};
  for (const name of ["content-type", "content-length", "transfer-encoding"]) {
    if (request.headers[name]) {
      headers[name] = request.headers[name];
    }
  }
  if (request.userId) {
    headers["x-user-id"] = request.userId;
  }
  request.headers = headers;
  next();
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
  const assets = new Map(
    [...SWAGGER_ASSETS].map(([filename, contentType]) => [
      filename,
      {
        contentType,
        content: fs.readFileSync(path.resolve(assetsDirectory, filename)),
      },
    ]),
  );

  return (request, responseForRequest, filename) => {
    const asset = assets.get(filename);
    if (!asset) {
      sendJson(responseForRequest, 404, { error: "Swagger asset not found" });
      return;
    }

    sendResponse(responseForRequest, 200, asset.content, {
      "Content-Type": asset.contentType,
      "Cache-Control": "public, max-age=3600",
    });
  };
}

function createMetricsHandler(metricsRegistry) {
  return async (request, response) => sendPrometheusMetrics(response, metricsRegistry);
}

async function createGatewayServer(environment = process.env) {
  const configuration = createConfiguration(environment);
  const { createProxyMiddleware } = await import("http-proxy-middleware");
  const metricsRegistry = new promClient.Registry();
  promClient.collectDefaultMetrics({ register: metricsRegistry });
  const app = express();
  app.disable('x-powered-by');
  app.enable("case sensitive routing");
  app.enable("strict routing");
  const recordHttpMetrics = createHttpMetrics(metricsRegistry, "gateway");
  const metricsHandler = createMetricsHandler(metricsRegistry);
  const swaggerAssetHandler = serveSwaggerAssets();
  const createServiceProxy = (target) =>
    createProxyMiddleware({ // NOSONAR - target is validated as an HTTP(S) origin in readServiceUrl
      target,
      changeOrigin: true,
      timeout: PROXY_TIMEOUT_MS,
      proxyTimeout: PROXY_TIMEOUT_MS,
      on: {
        error(error, request, response) {
          console.error("API gateway proxy error:", error.message);
          if (!response.headersSent) {
            sendJson(response, 503, { error: "Backend service unavailable" });
          }
        },
      },
    });
  const catalogProxy = createServiceProxy(configuration.catalogUrl);
  const cartProxy = createServiceProxy(configuration.cartUrl);

  app.use((request, response, next) => {
    recordHttpMetrics(request, response);
    applyCors(request, response, configuration.allowedOrigins);

    if (request.method === "OPTIONS") {
      sendResponse(response, 204, "");
      return;
    }
    next();
  });

  app.get("/metrics", metricsHandler);

  app.get("/api/docs", (request, response) => {
    sendResponse(response, 302, "", { Location: "/api/docs/" });
  });

  app.get("/api/docs/", (request, response) => {
    sendResponse(response, 200, createSwaggerPage(), {
      "Content-Type": "text/html; charset=utf-8",
    });
  });

  app.get("/api/docs/swagger-ui.css", (request, response) => {
    swaggerAssetHandler(request, response, "swagger-ui.css");
  });

  app.get("/api/docs/swagger-ui-bundle.js", (request, response) => {
    swaggerAssetHandler(request, response, "swagger-ui-bundle.js");
  });

  app.get("/api/docs/swagger-ui-standalone-preset.js", (request, response) => {
    swaggerAssetHandler(request, response, "swagger-ui-standalone-preset.js");
  });

  app.get("/api/openapi.json", (request, response) => {
    sendJson(response, 200, openApiDocument);
  });

  app.get("/api/health", (request, response) => {
    sendJson(response, 200, { status: "ok" });
  });

  app.put(
    /^\/api\/items\/\d+\/price$/,
    async (request, response, next) => {
      // Only administrators may change catalog prices.
      request.userId = await authenticateAdmin(request);
      next();
    },
    prepareProxyRequest,
    catalogProxy,
  );

  app.all(
    /^\/api\/items(?:\/.*)?$/,
    prepareProxyRequest,
    catalogProxy,
  );

  app.all(
    /^\/api\/cart(?:\/.*)?$/,
    async (request, response, next) => {
      // The gateway passes the verified identity to the cart service as its user scope.
      request.userId = await authenticate(request);
      next();
    },
    prepareProxyRequest,
    cartProxy,
  );

  app.use((request, response) => {
    sendJson(response, 404, { error: "Route not found" });
  });

  app.use((error, request, response, next) => {
    if (error instanceof AuthenticationError) {
      sendJson(response, error.status, { error: error.message });
      return;
    }

    console.error("API gateway error:", error);
    if (!response.headersSent) {
      sendJson(response, 500, { error: "Internal server error" });
      return;
    }
    next(error);
  });

  const server = http.createServer(app);
  return { server, configuration };
}

if (require.main === module) {
  createGatewayServer()
    .then(({ server, configuration }) => {
      server.listen(configuration.port, () => {
        console.log(`API gateway listening on port ${configuration.port}`);
      });
    })
    .catch((error) => {
      console.error("API gateway failed to start:", error);
      process.exitCode = 1;
    });
}

module.exports = {
  createGatewayServer,
  createConfiguration,
};
