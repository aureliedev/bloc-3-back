const http = require("node:http");
const promClient = require("prom-client");
const { Kafka } = require("kafkajs");
const { topic } = require("./price-events");

const metricsPort = 3003;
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

http
  .createServer(async (request, response) => {
    if (request.method !== "GET" || request.url !== "/metrics") {
      response.writeHead(404);
      return response.end();
    }

    response.writeHead(200, { "Content-Type": metricsRegistry.contentType });
    response.end(await metricsRegistry.metrics());
  })
  .listen(metricsPort, () => {
    console.info(`Price event worker metrics listening on port ${metricsPort}`);
  });

const kafka = new Kafka({
  clientId: "collector-price-worker",
  brokers: (process.env.KAFKA_BROKERS || "localhost:9092").split(","),
});
const consumer = kafka.consumer({ groupId: "collector-price-handlers" });

consumer
  .connect()
  .then(() => consumer.subscribe({ topic }))
  .then(() =>
    consumer.run({
      eachMessage: async ({ message }) => {
        const event = JSON.parse(message.value.toString());
        console.info(`Notify interested buyers about item ${event.itemId}`);
        // Price increases of 25% or more are sent for fraud review.
        if (Number(event.newPrice) >= Number(event.previousPrice) * 1.25) {
          flaggedEvents.inc();
          console.warn(`Flag item ${event.itemId} for fraud review`);
        }
        processedEvents.inc();
      },
    }),
  )
  .catch((error) => {
    console.error("Price event worker failed:", error);
    process.exitCode = 1;
  });
