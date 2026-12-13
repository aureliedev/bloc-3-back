const assert = require("node:assert/strict");
const { once } = require("node:events");
const { app } = require("../src/cart-service");

let server;
let baseUrl;

beforeAll(async () => {
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

async function postCart(body, authenticated = true) {
  const headers = { "Content-Type": "application/json" };
  if (authenticated) headers["x-user-id"] = "test-user";

  return fetch(`${baseUrl}/api/cart`, {
    method: "POST",
    headers,
    body,
  });
}

test("requires authentication before parsing a cart request body", async () => {
  const response = await postCart("{", false);
  assert.equal(response.status, 401);
  expect(await response.json()).toEqual({ error: "Authentication required" });
});

test("maps malformed JSON bodies to a client error", async () => {
  const malformedResponse = await postCart("{");
  assert.equal(malformedResponse.status, 400);
  expect(await malformedResponse.json()).toEqual({ error: "Invalid JSON body" });
});

test("rejects oversized request bodies", async () => {
  const largeJson = JSON.stringify("x".repeat(128 * 1024));
  const response = await postCart(largeJson);
  assert.equal(response.status, 413);
});

test("parses valid JSON scalars before validating the cart payload", async () => {
  const response = await postCart("123");
  assert.equal(response.status, 400);
  expect(await response.json()).toEqual({ error: "A valid itemId is required" });
});
