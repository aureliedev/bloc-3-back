const { once } = require("node:events");

const TEST_ITEM_ID = 1;
const TEST_USER_ID = "integration-test-user";
const OTHER_USER_ID = "integration-test-other-user";

function setEnvironment(values) {
  const previous = new Map(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

async function listen(app) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function startServiceStack() {
  const catalogEnvironment = setEnvironment({
    DB_HOST: "127.0.0.1",
    DB_PORT: process.env.TEST_CATALOG_DB_PORT || "15433",
    DB_USER: process.env.TEST_CATALOG_DB_USER || "catalog",
    DB_PASSWORD: process.env.TEST_DB_PASSWORD || "integration-test",
    DB_NAME: "collector_catalog_test",
    KAFKA_BROKERS: "localhost:9092",
  });
  const catalog = require("../../src/catalog-service");
  catalogEnvironment();

  const item = await catalog.pool.query("SELECT id FROM items WHERE id = $1", [TEST_ITEM_ID]);
  if (!item.rows[0]) {
    await catalog.pool.end();
    throw new Error("Catalog integration fixture item is missing");
  }

  const catalogServer = await listen(catalog.app);
  const catalogUrl = `http://127.0.0.1:${catalogServer.address().port}`;
  const cartEnvironment = setEnvironment({
    DB_HOST: "127.0.0.1",
    DB_PORT: process.env.TEST_CART_DB_PORT || "15434",
    DB_USER: process.env.TEST_CART_DB_USER || "cart",
    DB_PASSWORD: process.env.TEST_DB_PASSWORD || "integration-test",
    DB_NAME: "collector_cart_test",
    CATALOG_URL: catalogUrl,
  });
  const cart = require("../../src/cart-service");
  cartEnvironment();
  const cartServer = await listen(cart.app);

  let stopped = false;
  return {
    catalogUrl,
    cartUrl: `http://127.0.0.1:${cartServer.address().port}`,
    async stop() {
      if (stopped) return;
      stopped = true;
      const results = await Promise.allSettled([
        close(cartServer),
        close(catalogServer),
        cart.pool.query("DELETE FROM cart_lines WHERE user_id = ANY($1::text[])", [
          [TEST_USER_ID, OTHER_USER_ID],
        ]),
      ]);
      await Promise.all([cart.pool.end(), catalog.pool.end()]);
      const errors = results.filter((result) => result.status === "rejected");
      if (errors.length) {
        throw new AggregateError(
          errors.map((result) => result.reason),
          "Failed to clean up integration-test services",
        );
      }
    },
  };
}

module.exports = { OTHER_USER_ID, TEST_ITEM_ID, TEST_USER_ID, startServiceStack };
