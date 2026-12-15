const express = require("express");
const promClient = require("prom-client");
const { Kafka } = require("kafkajs");
const { sendPrometheusMetrics } = require("./http-metrics");
const { topic } = require("./price-events");

function createPriceEventHandler(processedEvents, flaggedEvents, logger = console) {
  return async ({ message }) => {
    const event = JSON.parse(message.value.toString());
    logger.info(`Notify interested buyers about item ${event.itemId}`);
    // Price increases of 25% or more are sent for fraud review.
    if (Number(event.newPrice) >= Number(event.previousPrice) * 1.25) {
      flaggedEvents.inc();
      logger.warn(`Flag item ${event.itemId} for fraud review`);
    }
    processedEvents.inc();
  };
}

function createMetricsApp(metricsRegistry) {
  const metricsApp = express();
  metricsApp.disable("x-powered-by");
  metricsApp.enable("case sensitive routing");
  metricsApp.enable("strict routing");
  metricsApp.use((request, response, next) => {
    if (request.method === "OPTIONS") {
      response.writeHead(404);
      response.end();
      return;
    }
    next();
  });
  metricsApp.get("/metrics", async (request, response) => {
    if (request.originalUrl !== "/metrics") {
      response.writeHead(404);
      response.end();
      return;
    }
    await sendPrometheusMetrics(response, metricsRegistry);
  });
  metricsApp.use((request, response) => {
    response.writeHead(404);
    response.end();
  });
  return metricsApp;
}

function startConsumer(consumer, handleMessage) {
  return consumer
    .connect()
    .then(() => consumer.subscribe({ topic }))
    .then(() => consumer.run({ eachMessage: handleMessage }))
    .catch((error) => {
      console.error("Price event worker failed:", error);
      process.exitCode = 1;
    });
}

function startWorker({ kafka: configuredKafka, metricsPort = 3003 } = {}) {
  const metricsRegistry = new promClient.Registry();
  promClient.collectDefaultMetrics({ register: metricsRegistry });
  const processedEvents = new promClient.Counter({
    name: "price_events_processed_total",
    help: "Total price-change events processed by the worker",
    registers: [metricsRegistry],
  });
  const flaggedEvents = new promClient.Counter({
    name: "price_events_flagged_total",
    help: "Total price-change events flagged for fraud review",
    registers: [metricsRegistry],
  });
  const metricsServer = createMetricsApp(metricsRegistry).listen(metricsPort, () => {
    console.info(`Price event worker metrics listening on port ${metricsPort}`);
  });

  const kafka =
    configuredKafka ||
    new Kafka({
      clientId: "collector-price-worker",
      brokers: (process.env.KAFKA_BROKERS || "localhost:9092").split(","),
    });
  const consumer = kafka.consumer({ groupId: "collector-price-handlers" });
  const handleMessage = createPriceEventHandler(processedEvents, flaggedEvents);
  return { metricsServer, consumer, startup: startConsumer(consumer, handleMessage) };
}

if (require.main === module) {
  startWorker();
}

module.exports = { createMetricsApp, createPriceEventHandler, startConsumer, startWorker };
