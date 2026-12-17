const express = require("express");
const { Kafka } = require("kafkajs");
const { topic } = require("../../../shared/price-events");

function createPriceEventHandler(logger = console) {
  return async ({ message }) => {
    const event = JSON.parse(message.value.toString());
    logger.info(`Notify interested buyers about item ${event.itemId}`);
    // Price increases of 25% or more are sent for fraud review.
    if (Number(event.newPrice) >= Number(event.previousPrice) * 1.25) {
      logger.warn(`Flag item ${event.itemId} for fraud review`);
    }
  };
}

function createHealthApp() {
  const healthApp = express();
  healthApp.disable("x-powered-by");
  healthApp.enable("case sensitive routing");
  healthApp.enable("strict routing");
  healthApp.get("/health", (request, response) => {
    response.status(200).json({ status: "ok" });
  });
  healthApp.use((request, response) => {
    response.writeHead(404);
    response.end();
  });
  return healthApp;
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

function startWorker({ kafka: configuredKafka, port = 3003 } = {}) {
  const healthServer = createHealthApp().listen(port, () => {
    console.info(`Price event worker health endpoint listening on port ${port}`);
  });

  const kafka =
    configuredKafka ||
    new Kafka({
      clientId: "collector-price-worker",
      brokers: (process.env.KAFKA_BROKERS || "localhost:9092").split(","),
    });
  const consumer = kafka.consumer({ groupId: "collector-price-handlers" });
  const handleMessage = createPriceEventHandler();
  return { healthServer, consumer, startup: startConsumer(consumer, handleMessage) };
}

if (require.main === module) {
  startWorker();
}

module.exports = { createHealthApp, createPriceEventHandler, startConsumer, startWorker };
