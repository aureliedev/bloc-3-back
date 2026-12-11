const { Kafka } = require("kafkajs");

const topic = "collector.item-price-changed";

/** Creates a publisher that connects lazily and retries after a failed connection. */
function createPriceEventPublisher(producer) {
  let connection;

  return {
    async publish(event) {
      if (!connection) {
        connection = producer.connect().catch((error) => {
          connection = undefined;
          throw error;
        });
      }
      await connection;
      await producer.send({
        topic,
        messages: [
          {
            // Use the item ID as the key so events for an item share a Kafka partition.
            key: String(event.itemId),
            value: JSON.stringify(event),
          },
        ],
      });
    },
    disconnect() {
      return producer.disconnect();
    },
  };
}

/** Builds the Kafka producer from the configured broker list. */
function createPriceEventProducer(environment = process.env) {
  const brokers = (environment.KAFKA_BROKERS || "localhost:9092")
    .split(",")
    .map((broker) => broker.trim())
    .filter(Boolean);
  if (brokers.length === 0) {
    throw new Error("KAFKA_BROKERS must contain at least one broker");
  }

  const kafka = new Kafka({ clientId: "collector-catalog", brokers });
  return createPriceEventPublisher(kafka.producer());
}

module.exports = { createPriceEventProducer, createPriceEventPublisher, topic };
