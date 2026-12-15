const assert = require("node:assert/strict");
const { createPriceEventPublisher } = require("../src/price-events");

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
