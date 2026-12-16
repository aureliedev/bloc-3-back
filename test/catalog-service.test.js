const assert = require("node:assert/strict");
const { once } = require("node:events");
jest.mock("pg", () => ({
  Pool: jest.fn().mockImplementation(() => ({
    query: jest.fn(),
  })),
}));
const { Pool } = require("pg");
const { app } = require("../src/catalog-service");

let server;
let baseUrl;
const pool = Pool.mock.results[0].value;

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

beforeEach(() => {
  pool.query.mockReset();
});

test("validates the price route before accessing the database", async () => {
  const response = await fetch(`${baseUrl}/api/items/1/price?price=invalid`, {
    method: "PUT",
  });
  assert.equal(response.status, 400);
  expect(await response.json()).toEqual({
    error: "A non-negative price with at most two decimals is required",
  });
});

test("rejects invalid item IDs", async () => {
  const invalidResponse = await fetch(`${baseUrl}/api/items/not-an-id`);
  assert.equal(invalidResponse.status, 404);
  expect(await invalidResponse.json()).toEqual({ error: "Route not found" });
});
