const assert = require("node:assert/strict");
const {
  OTHER_USER_ID,
  TEST_ITEM_ID,
  TEST_USER_ID,
  startServiceStack,
} = require("../support/service-stack");

let stack;

beforeAll(async () => {
  stack = await startServiceStack();
}, 40000);

afterAll(async () => {
  await stack?.stop();
});

test("catalog and cart services persist item snapshots and isolate users", async () => {
  const itemResponse = await fetch(`${stack.catalogUrl}/api/items/${TEST_ITEM_ID}`);
  assert.equal(itemResponse.status, 200);
  const item = await itemResponse.json();
  expect(item).toMatchObject({
    id: TEST_ITEM_ID,
    name: "Polaroid Land Camera",
    price: "145.00",
  });

  const createResponse = await fetch(`${stack.cartUrl}/api/cart`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-User-Id": TEST_USER_ID,
    },
    body: JSON.stringify({ itemId: TEST_ITEM_ID }),
  });
  assert.equal(createResponse.status, 201);
  const createdLine = await createResponse.json();
  expect(createdLine.item).toEqual(item);

  const ownCartResponse = await fetch(`${stack.cartUrl}/api/cart`, {
    headers: { "X-User-Id": TEST_USER_ID },
  });
  assert.equal(ownCartResponse.status, 200);
  expect(await ownCartResponse.json()).toEqual([createdLine]);

  const otherCartResponse = await fetch(`${stack.cartUrl}/api/cart`, {
    headers: { "X-User-Id": OTHER_USER_ID },
  });
  assert.equal(otherCartResponse.status, 200);
  expect(await otherCartResponse.json()).toEqual([]);

  const deleteResponse = await fetch(`${stack.cartUrl}/api/cart/${createdLine.id}`, {
    method: "DELETE",
    headers: { "X-User-Id": TEST_USER_ID },
  });
  assert.equal(deleteResponse.status, 204);

  const emptyCartResponse = await fetch(`${stack.cartUrl}/api/cart`, {
    headers: { "X-User-Id": TEST_USER_ID },
  });
  assert.equal(emptyCartResponse.status, 200);
  expect(await emptyCartResponse.json()).toEqual([]);
});

test("cart maps a missing catalog item to not found without storing a line", async () => {
  const missingItemId = 999999;
  const createResponse = await fetch(`${stack.cartUrl}/api/cart`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-User-Id": TEST_USER_ID,
    },
    body: JSON.stringify({ itemId: missingItemId }),
  });

  assert.equal(createResponse.status, 404);
  expect(await createResponse.json()).toEqual({ error: "Item not found" });

  const cartResponse = await fetch(`${stack.cartUrl}/api/cart`, {
    headers: { "X-User-Id": TEST_USER_ID },
  });
  assert.equal(cartResponse.status, 200);
  expect(await cartResponse.json()).toEqual([]);
});
