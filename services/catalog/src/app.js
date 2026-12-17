const express = require("express");
const promClient = require("prom-client");
const { createHttpMetrics, sendPrometheusMetrics } = require("../../../shared/http-metrics");
const { sendJson } = require("../../../shared/http-response");
const { registerItemRoutes } = require("./item-routes");

function createCatalogApp({ pool, priceEventProducer }) {
  const metricsRegistry = new promClient.Registry();
  promClient.collectDefaultMetrics({ register: metricsRegistry });
  const recordHttpMetrics = createHttpMetrics(metricsRegistry, "catalog");
  const app = express();
  app.disable("x-powered-by");
  app.enable("case sensitive routing");
  app.enable("strict routing");

  app.use((request, response, next) => {
    recordHttpMetrics(request, response);
    next();
  });

  app.use((request, response, next) => {
    if (request.method === "OPTIONS") {
      sendJson(response, 404, { error: "Route not found" });
      return;
    }
    next();
  });

  app.get("/health", (request, response) => {
    sendJson(response, 200, { status: "ok" });
  });

  app.get("/ready", async (request, response) => {
    await pool.query("SELECT 1");
    sendJson(response, 200, { status: "ready" });
  });

  app.get("/metrics", async (request, response) => {
    await sendPrometheusMetrics(response, metricsRegistry);
  });

  registerItemRoutes(app, { pool, priceEventProducer });

  app.use((request, response) => {
    sendJson(response, 404, { error: "Route not found" });
  });

  app.use((error, request, response, next) => {
    console.error("Catalog service error:", error.message);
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
      error: error.status ? error.message : "Catalog service unavailable",
    });
  });

  return app;
}

module.exports = { createCatalogApp };
