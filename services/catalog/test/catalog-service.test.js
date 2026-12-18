const assert = require("node:assert/strict");
const { once } = require("node:events");
jest.mock("pg", () => ({
  Pool: jest.fn().mockImplementation(() => ({
    query: jest.fn(),
    connect: jest.fn(),
  })),
}));
jest.mock("../../../shared/price-events", () => ({
  createPriceEventProducer: jest.fn(() => ({ publish: jest.fn() })),
}));
const { Pool } = require("pg");
const { createPriceEventProducer } = require("../../../shared/price-events");
const { app } = require("../src");

let server;
let baseUrl;
const pool = Pool.mock.results[0].value;
const priceEventProducer = createPriceEventProducer.mock.results[0].value;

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
  pool.connect.mockReset();
  priceEventProducer.publish.mockReset();
});

test("validates item updates before accessing the database", async () => {
  const response = await fetch(`${baseUrl}/api/items/1`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Item",
      category: "design",
      label: "Design",
      price: 1.001,
      icon: "T",
      description: "An item",
    }),
  });
  assert.equal(response.status, 400);
  expect(await response.json()).toEqual({ error: "A valid item is required" });
  expect(pool.connect).not.toHaveBeenCalled();
});

test("rejects invalid item IDs", async () => {
  const invalidResponse = await fetch(`${baseUrl}/api/items/not-an-id`);
  assert.equal(invalidResponse.status, 404);
  expect(await invalidResponse.json()).toEqual({ error: "Route not found" });
});

test("validates a new item before inserting it", async () => {
  const response = await fetch(`${baseUrl}/api/items`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "  ",
      category: "design",
      label: "Design",
      price: 12.5,
      icon: "◉",
      description: "A collectible item",
    }),
  });

  assert.equal(response.status, 400);
  expect(await response.json()).toEqual({ error: "A valid item is required" });
  expect(pool.query).not.toHaveBeenCalled();
});

test("rejects a negative item price", async () => {
  const response = await fetch(`${baseUrl}/api/items`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Item",
      category: "design",
      label: "Design",
      price: -0.01,
      icon: "T",
      description: "An item",
    }),
  });

  assert.equal(response.status, 400);
  expect(pool.query).not.toHaveBeenCalled();
});

test("creates a valid item and returns the inserted row", async () => {
  const createdItem = {
    id: 8,
    name: "New item",
    category: "design",
    label: "Design",
    price: "12.50",
    icon: "😀".repeat(8),
    description: "A collectible item",
  };
  pool.query.mockResolvedValue({ rows: [createdItem] });
  const response = await fetch(`${baseUrl}/api/items`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-User-Id": "seller-one",
      "X-User-Role": "vendeur",
    },
    body: JSON.stringify({
      name: " New item ",
      category: " design ",
      label: " Design ",
      price: 12.5,
      icon: ` ${createdItem.icon} `,
      description: " A collectible item ",
    }),
  });

  assert.equal(response.status, 201);
  expect(await response.json()).toEqual(createdItem);
  expect(pool.query).toHaveBeenCalledWith(
    expect.stringContaining("INSERT INTO items"),
    ["New item", "design", "Design", 12.5, "😀".repeat(8), "A collectible item", "seller-one"],
  );
});

test("requires a seller identity to create an item", async () => {
  const response = await fetch(`${baseUrl}/api/items`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Item",
      category: "design",
      label: "Design",
      price: 12.5,
      icon: "T",
      description: "An item",
    }),
  });

  assert.equal(response.status, 403);
  expect(pool.query).not.toHaveBeenCalled();
});

test.each([
  ["vendeur", "seller-one"],
  ["admin", "admin-one"],
])("%s updates item details and publishes an event when its price changes", async (role, userId) => {
  const client = {
    query: jest
      .fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ rows: [{ id: 8, price: "12.50" }] })
      .mockResolvedValueOnce({
        rows: [{
          id: 8,
          name: "Updated item",
          category: "pop",
          label: "Pop",
          price: "15.00",
          icon: "P",
          description: "Updated description",
        }],
      })
      .mockResolvedValueOnce({}),
    release: jest.fn(),
  };
  pool.connect.mockResolvedValue(client);
  const response = await fetch(`${baseUrl}/api/items/8`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-User-Id": userId, "X-User-Role": role },
    body: JSON.stringify({
      name: "Updated item",
      category: "pop",
      label: "Pop",
      price: 15,
      icon: "P",
      description: "Updated description",
    }),
  });

  assert.equal(response.status, 200);
  expect(await response.json()).toEqual({
    id: 8,
    name: "Updated item",
    category: "pop",
    label: "Pop",
    price: "15.00",
    icon: "P",
    description: "Updated description",
  });
  expect(client.query).toHaveBeenNthCalledWith(3, expect.stringContaining("SET name = $1"), [
    "Updated item",
    "pop",
    "Pop",
    15,
    "P",
    "Updated description",
    "8",
  ]);
  expect(client.query).toHaveBeenNthCalledWith(
    2,
    "SELECT id, price FROM items WHERE id = $1 AND ($2 = 'admin' OR owner_id = $3) FOR UPDATE",
    ["8", role, userId],
  );
  expect(priceEventProducer.publish).toHaveBeenCalledWith({
    eventType: "item.price-changed",
    itemId: 8,
    previousPrice: "12.50",
    newPrice: "15.00",
  });
  expect(client.query).toHaveBeenLastCalledWith("COMMIT");
  expect(client.release).toHaveBeenCalled();
});

test("updates non-price details without publishing a price event", async () => {
  const client = {
    query: jest
      .fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ rows: [{ id: 8, price: "12.50" }] })
      .mockResolvedValueOnce({
        rows: [{
          id: 8,
          name: "Renamed item",
          category: "design",
          label: "Design",
          price: "12.50",
          icon: "R",
          description: "Updated description",
        }],
      })
      .mockResolvedValueOnce({}),
    release: jest.fn(),
  };
  pool.connect.mockResolvedValue(client);

  const response = await fetch(`${baseUrl}/api/items/8`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-User-Id": "seller-one", "X-User-Role": "vendeur" },
    body: JSON.stringify({
      name: "Renamed item",
      category: "design",
      label: "Design",
      price: 12.5,
      icon: "R",
      description: "Updated description",
    }),
  });

  assert.equal(response.status, 200);
  expect(priceEventProducer.publish).not.toHaveBeenCalled();
});

test("returns not found when updating a missing item", async () => {
  const client = {
    query: jest.fn().mockResolvedValueOnce({}).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({}),
    release: jest.fn(),
  };
  pool.connect.mockResolvedValue(client);

  const response = await fetch(`${baseUrl}/api/items/99`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-User-Id": "seller-one", "X-User-Role": "vendeur" },
    body: JSON.stringify({
      name: "Item",
      category: "design",
      label: "Design",
      price: 1,
      icon: "T",
      description: "An item",
    }),
  });

  assert.equal(response.status, 404);
  expect(await response.json()).toEqual({ error: "Item not found" });
  expect(client.query).toHaveBeenLastCalledWith("ROLLBACK");
  expect(client.release).toHaveBeenCalled();
});

test("requires a seller identity to update an item", async () => {
  const response = await fetch(`${baseUrl}/api/items/8`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Item",
      category: "design",
      label: "Design",
      price: 1,
      icon: "T",
      description: "An item",
    }),
  });
  assert.equal(response.status, 403);
  expect(pool.connect).not.toHaveBeenCalled();
});

test("deletes only a seller's own item and allows admins to delete any item", async () => {
  pool.query
    .mockResolvedValueOnce({ rowCount: 1 })
    .mockResolvedValueOnce({ rowCount: 0 })
    .mockResolvedValueOnce({ rowCount: 1 })
    .mockResolvedValueOnce({ rowCount: 0 });

  const deletedResponse = await fetch(`${baseUrl}/api/items/8`, {
    method: "DELETE",
    headers: { "X-User-Id": "seller-one", "X-User-Role": "vendeur" },
  });
  assert.equal(deletedResponse.status, 204);
  expect(await deletedResponse.text()).toBe("");
  expect(pool.query).toHaveBeenNthCalledWith(
    1,
    expect.stringContaining("owner_id = $3"),
    ["8", "vendeur", "seller-one"],
  );

  const notOwnedResponse = await fetch(`${baseUrl}/api/items/9`, {
    method: "DELETE",
    headers: { "X-User-Id": "seller-two", "X-User-Role": "vendeur" },
  });
  assert.equal(notOwnedResponse.status, 404);
  expect(await notOwnedResponse.json()).toEqual({ error: "Item not found" });

  const adminResponse = await fetch(`${baseUrl}/api/items/9`, {
    method: "DELETE",
    headers: { "X-User-Id": "admin", "X-User-Role": "admin" },
  });
  assert.equal(adminResponse.status, 204);
  expect(pool.query).toHaveBeenNthCalledWith(
    3,
    expect.stringContaining("$2 = 'admin'"),
    ["9", "admin", "admin"],
  );

  const missingResponse = await fetch(`${baseUrl}/api/items/10`, {
    method: "DELETE",
    headers: { "X-User-Id": "seller-one", "X-User-Role": "vendeur" },
  });
  assert.equal(missingResponse.status, 404);
  expect(await missingResponse.json()).toEqual({ error: "Item not found" });
});

test("requires a seller or admin identity to delete an item", async () => {
  const response = await fetch(`${baseUrl}/api/items/8`, { method: "DELETE" });

  assert.equal(response.status, 403);
  expect(pool.query).not.toHaveBeenCalled();
});
