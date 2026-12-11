const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createPriceEventPublisher, topic } = require("../src/price-events");

test("publishes price changes with the item as Kafka message key", async () => {
  const calls = [];
  const publisher = createPriceEventPublisher({
    async connect() {
      calls.push("connect");
    },
    async send(message) {
      calls.push(message);
    },
    async disconnect() {},
  });
  const event = { eventType: "item.price-changed", itemId: 7, newPrice: "12.00" };

  await publisher.publish(event);

  assert.deepEqual(calls, [
    "connect",
    {
      topic,
      messages: [{ key: "7", value: JSON.stringify(event) }],
    },
  ]);
});

test("retries the Kafka connection after a failed first attempt", async () => {
  let connectionAttempts = 0;
  const publisher = createPriceEventPublisher({
    async connect() {
      connectionAttempts += 1;
      if (connectionAttempts === 1) throw new Error("Broker unavailable");
    },
    async send() {},
    async disconnect() {},
  });

  await assert.rejects(publisher.publish({ itemId: 1 }), /Broker unavailable/);
  await publisher.publish({ itemId: 1 });
  assert.equal(connectionAttempts, 2);
});
