const assert = require("node:assert/strict");
const { TEST_ITEM_ID, TEST_USER_ID, startServiceStack } = require("../support/service-stack");

let stack;
const initialProcessExitCode = process.exitCode;

beforeAll(async () => {
  stack = await startServiceStack({ gateway: true });
}, 40000);

afterAll(async () => {
  await stack?.stop();
  process.exitCode = initialProcessExitCode;
});

async function waitForMetric(metricName, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(stack.workerMetricsUrl);
      if (!response.ok) throw new Error(`Worker metrics returned HTTP ${response.status}`);
      const metrics = await response.text();
      const value = metrics
        .split("\n")
        .find((line) => line.startsWith(`${metricName} `))
        ?.split(/\s+/)[1];
      if (Number(value) >= 1) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Kafka worker did not report ${metricName}`, { cause: lastError });
}

test("gateway authenticates users and completes catalog-to-cart flows", async () => {
  const healthResponse = await fetch(`${stack.gatewayUrl}/api/health`);
  assert.equal(healthResponse.status, 200);
  expect(await healthResponse.json()).toEqual({ status: "ok" });

  const itemResponse = await fetch(`${stack.gatewayUrl}/api/items/${TEST_ITEM_ID}`);
  assert.equal(itemResponse.status, 200);
  const item = await itemResponse.json();
  expect(item).toMatchObject({ id: TEST_ITEM_ID, name: "Polaroid Land Camera" });

  const unauthenticatedResponse = await fetch(`${stack.gatewayUrl}/api/cart`);
  assert.equal(unauthenticatedResponse.status, 401);

  const userToken = await stack.signToken(TEST_USER_ID);
  const cartHeaders = { Authorization: `Bearer ${userToken}` };
  const initialCartResponse = await fetch(`${stack.gatewayUrl}/api/cart`, {
    headers: cartHeaders,
  });
  assert.equal(initialCartResponse.status, 200);
  expect(await initialCartResponse.json()).toEqual([]);

  const createResponse = await fetch(`${stack.gatewayUrl}/api/cart`, {
    method: "POST",
    headers: { ...cartHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ itemId: TEST_ITEM_ID }),
  });
  assert.equal(createResponse.status, 201);
  const createdLine = await createResponse.json();
  expect(createdLine.item).toEqual(item);

  const otherUserToken = await stack.signToken("integration-test-other-user");
  const otherUserCartResponse = await fetch(`${stack.gatewayUrl}/api/cart`, {
    headers: { Authorization: `Bearer ${otherUserToken}` },
  });
  assert.equal(otherUserCartResponse.status, 200);
  expect(await otherUserCartResponse.json()).toEqual([]);

  const deleteResponse = await fetch(`${stack.gatewayUrl}/api/cart/${createdLine.id}`, {
    method: "DELETE",
    headers: cartHeaders,
  });
  assert.equal(deleteResponse.status, 204);

  const finalCartResponse = await fetch(`${stack.gatewayUrl}/api/cart`, {
    headers: cartHeaders,
  });
  assert.equal(finalCartResponse.status, 200);
  expect(await finalCartResponse.json()).toEqual([]);

  const adminToken = await stack.signToken(TEST_USER_ID, ["admin"]);
  const priceResponse = await fetch(
    `${stack.gatewayUrl}/api/items/${TEST_ITEM_ID}/price?price=200.00`,
    {
      method: "PUT",
      headers: { Authorization: `Bearer ${adminToken}` },
    },
  );
  assert.equal(priceResponse.status, 200);
  expect(Number((await priceResponse.json()).price)).toBe(200);

  await waitForMetric("price_events_processed_total");
  await waitForMetric("price_events_flagged_total");
});
