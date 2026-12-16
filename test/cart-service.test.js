const assert = require("node:assert/strict");
const { once } = require("node:events");
jest.mock("pg", () => ({
  Pool: jest.fn().mockImplementation(() => ({ query: jest.fn() })),
}));
const { Pool } = require("pg");
const { app } = require("../src/cart-service");

let server;
let baseUrl;
const pool = Pool.mock.results[0].value;
const originalFetch = global.fetch;

beforeAll(async () => {
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  pool.query.mockReset();
});

afterAll(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

async function postCart(body, authenticated = true) {
  const headers = { "Content-Type": "application/json" };
  if (authenticated) headers["x-user-id"] = "test-user";

  return originalFetch(`${baseUrl}/api/cart`, {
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

test.each(["123", '{"itemId":0}'])(
  "rejects invalid cart payload %s",
  async (body) => {
    const response = await postCart(body);
    assert.equal(response.status, 400);
    expect(await response.json()).toEqual({ error: "A valid itemId is required" });
    expect(pool.query).not.toHaveBeenCalled();
  },
);

test("maps catalog service failures to service unavailable", async () => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: false,
    status: 500,
  });

  const response = await postCart('{"itemId":7}');

  assert.equal(response.status, 503);
  expect(await response.json()).toEqual({ error: "Catalog service unavailable" });
  expect(pool.query).not.toHaveBeenCalled();
});
