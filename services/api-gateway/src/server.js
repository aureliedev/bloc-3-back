const express = require("express");
const http = require("node:http");
const promClient = require("prom-client");
const { createConfiguration } = require("./config");
const {
  authenticateSeller,
  authenticateItemDeleter,
  AuthenticationError,
} = require("./keycloak");
const { createHttpMetrics, sendPrometheusMetrics } = require("../../../shared/http-metrics");
const { sendJson } = require("../../../shared/http-response");
const openApiDocument = require("./openapi.json");
const { createSwaggerPage, serveSwaggerAssets } = require("./swagger");

const PROXY_TIMEOUT_MS = 5000;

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
  if (request.itemRole) {
    headers["x-user-role"] = request.itemRole;
  }
  request.headers = headers;
  next();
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

  const requireSeller = async (request, response, next) => {
    const identity = await authenticateSeller(request);
    request.userId = identity.userId;
    request.itemRole = identity.role;
    next();
  };

  const requireItemDeleter = async (request, response, next) => {
    const identity = await authenticateItemDeleter(request);
    request.userId = identity.userId;
    request.itemRole = identity.role;
    next();
  };

  app.post(
    "/api/items",
    requireSeller,
    prepareProxyRequest,
    catalogProxy,
  );

  app.delete(
    /^\/api\/items\/\d+$/,
    requireItemDeleter,
    prepareProxyRequest,
    catalogProxy,
  );

  app.put(
    /^\/api\/items\/\d+$/,
    requireSeller,
    prepareProxyRequest,
    catalogProxy,
  );

  app.all(
    /^\/api\/items(?:\/.*)?$/,
    prepareProxyRequest,
    catalogProxy,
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

module.exports = {
  createGatewayServer,
  createConfiguration,
};
