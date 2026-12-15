const http = require("node:http");
const { once } = require("node:events");
const { Kafka } = require("kafkajs");
const { topic } = require("../../src/price-events");

const TEST_ITEM_ID = 1;
const TEST_USER_ID = "integration-test-user";
const OTHER_USER_ID = "integration-test-other-user";
const TOKEN_ISSUER = "http://identity.test/realms/integration";
const TOKEN_KEY_ID = "integration-test-key";
const KAFKA_BROKERS = "localhost:19092";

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

async function closeServer(server) {
  if (!server?.listening) return;
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function createTestKafkaTopic() {
  const admin = new Kafka({
    clientId: "collector-integration-test",
    brokers: [KAFKA_BROKERS],
  }).admin();
  await admin.connect();
  try {
    if (!(await admin.listTopics()).includes(topic)) {
      await admin.createTopics({
        topics: [{ topic, numPartitions: 1, replicationFactor: 1 }],
        waitForLeaders: true,
      });
    }
  } finally {
    await admin.disconnect();
  }
}

async function stopServiceStack(stack) {
  const errors = [];
  const attempt = async (operation) => {
    try {
      await operation();
    } catch (error) {
      errors.push(error);
    }
  };

  if (stack.worker) await attempt(() => stack.worker.consumer.disconnect());
  for (const server of [...stack.servers].reverse()) {
    await attempt(() => closeServer(server));
  }
  if (stack.priceEventProducer) {
    await attempt(() => stack.priceEventProducer.disconnect());
  }
  if (stack.cartPool) {
    await attempt(() =>
      stack.cartPool.query(
        "DELETE FROM cart_lines WHERE user_id = ANY($1::text[])",
        [[TEST_USER_ID, OTHER_USER_ID]],
      ),
    );
  }
  if (stack.catalogPool && stack.originalPrice !== undefined) {
    await attempt(() =>
      stack.catalogPool.query("UPDATE items SET price = $1 WHERE id = $2", [
        stack.originalPrice,
        TEST_ITEM_ID,
      ]),
    );
  }
  for (const pool of stack.pools) await attempt(() => pool.end());
  for (const restore of stack.restoreEnvironment.reverse()) restore();
  if (errors.length > 0) {
    throw new AggregateError(errors, "Failed to clean up integration-test services");
  }
}

async function startServiceStack({ gateway = false } = {}) {
  const servers = [];
  const pools = [];
  const restoreEnvironment = [];
  const stack = { servers, pools, restoreEnvironment };

  try {
    restoreEnvironment.push(
      setEnvironment({
        DB_HOST: "127.0.0.1",
        DB_PORT: process.env.TEST_CATALOG_DB_PORT || "15433",
        DB_USER: process.env.TEST_CATALOG_DB_USER || "catalog",
        DB_PASSWORD: process.env.TEST_DB_PASSWORD || "integration-test",
        DB_NAME: "collector_catalog_test",
        KAFKA_BROKERS,
      }),
    );
    const catalog = require("../../src/catalog-service");
    stack.catalogPool = catalog.pool;
    stack.priceEventProducer = catalog.priceEventProducer;
    pools.push(catalog.pool);
    const item = await catalog.pool.query("SELECT price FROM items WHERE id = $1", [TEST_ITEM_ID]);
    if (!item.rows[0]) throw new Error("Catalog integration fixture item is missing");
    stack.originalPrice = item.rows[0].price;
    const catalogServer = await listen(catalog.app);
    servers.push(catalogServer);
    const catalogUrl = `http://127.0.0.1:${catalogServer.address().port}`;

    restoreEnvironment.push(
      setEnvironment({
        DB_HOST: "127.0.0.1",
        DB_PORT: process.env.TEST_CART_DB_PORT || "15434",
        DB_USER: process.env.TEST_CART_DB_USER || "cart",
        DB_PASSWORD: process.env.TEST_DB_PASSWORD || "integration-test",
        DB_NAME: "collector_cart_test",
        CATALOG_URL: catalogUrl,
      }),
    );
    const cart = require("../../src/cart-service");
    stack.cartPool = cart.pool;
    pools.push(cart.pool);
    const cartServer = await listen(cart.app);
    servers.push(cartServer);
    const cartUrl = `http://127.0.0.1:${cartServer.address().port}`;

    Object.assign(stack, { catalogUrl, cartUrl });
    if (gateway) {
      const { exportJWK, generateKeyPair, SignJWT } = await import("jose");
      const { privateKey, publicKey } = await generateKeyPair("RS256");
      const publicJwk = Object.assign(await exportJWK(publicKey), {
        kid: TOKEN_KEY_ID,
        alg: "RS256",
        use: "sig",
      });
      const jwksServer = http.createServer((request, response) => {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ keys: [publicJwk] }));
      });
      jwksServer.listen(0, "127.0.0.1");
      await once(jwksServer, "listening");
      servers.push(jwksServer);
      restoreEnvironment.push(
        setEnvironment({
          KEYCLOAK_JWKS_URL: `http://127.0.0.1:${jwksServer.address().port}/jwks`,
          KEYCLOAK_ISSUER: TOKEN_ISSUER,
          KEYCLOAK_AUDIENCE: "collector-api",
        }),
      );

      await createTestKafkaTopic();
      const { startWorker } = require("../../src/price-event-worker");
      stack.worker = startWorker({ metricsPort: 0 });
      servers.push(stack.worker.metricsServer);
      await stack.worker.startup;
      if (process.exitCode === 1) throw new Error("Price event worker failed to start");
      stack.workerMetricsUrl =
        `http://127.0.0.1:${stack.worker.metricsServer.address().port}/metrics`;

      const { createGatewayServer } = require("../../src/api-gateway");
      const { server: gatewayServer } = await createGatewayServer({
        CATALOG_URL: catalogUrl,
        CART_URL: cartUrl,
        CORS_ORIGIN: "http://shop.test",
      });
      servers.push(gatewayServer);
      gatewayServer.listen(0, "127.0.0.1");
      await once(gatewayServer, "listening");
      stack.gatewayUrl = `http://127.0.0.1:${gatewayServer.address().port}`;
      stack.signToken = (subject = TEST_USER_ID, roles = []) =>
        new SignJWT({ realm_access: { roles } })
          .setProtectedHeader({ alg: "RS256", kid: TOKEN_KEY_ID })
          .setIssuer(TOKEN_ISSUER)
          .setAudience("collector-api")
          .setSubject(subject)
          .setExpirationTime("2m")
          .sign(privateKey);
    }

    return { ...stack, stop: () => stopServiceStack(stack) };
  } catch (error) {
    try {
      await stopServiceStack(stack);
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Failed to start test services");
    }
    throw error;
  }
}

module.exports = { OTHER_USER_ID, TEST_ITEM_ID, TEST_USER_ID, startServiceStack };
