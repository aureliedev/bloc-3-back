const assert = require("node:assert/strict");
const { once } = require("node:events");
const { after, before, test } = require("node:test");
const { app } = require("../src/catalog-service");

let server;
let baseUrl;

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test("serves the catalog health route", async () => {
  const response = await fetch(`${baseUrl}/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
});

test("validates the price route before accessing the database", async () => {
  const response = await fetch(`${baseUrl}/api/items/1/price?price=invalid`, {
    method: "PUT",
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    error: "A non-negative price with at most two decimals is required",
  });
});

test("returns the JSON not-found response for unmatched routes", async () => {
  const response = await fetch(`${baseUrl}/api/items/not-an-id`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "Route not found" });
});

test("rejects OPTIONS routes", async () => {
  const optionsResponse = await fetch(`${baseUrl}/health`, { method: "OPTIONS" });
  assert.equal(optionsResponse.status, 404);
  assert.deepEqual(await optionsResponse.json(), { error: "Route not found" });
});
