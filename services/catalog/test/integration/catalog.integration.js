const assert = require("node:assert/strict");
const { TEST_ITEM_ID, startServiceStack } = require("../support/service-stack");

let stack;
let createdItemId;

beforeAll(async () => {
  stack = await startServiceStack();
}, 40000);

afterAll(async () => {
  if (createdItemId) {
    await fetch(`${stack.catalogUrl}/api/items/${createdItemId}`, { method: "DELETE" });
  }
  await stack?.stop();
});

test("catalog creates, reads, and deletes items", async () => {
  const itemResponse = await fetch(`${stack.catalogUrl}/api/items/${TEST_ITEM_ID}`);
  assert.equal(itemResponse.status, 200);
  expect(await itemResponse.json()).toMatchObject({
    id: TEST_ITEM_ID,
    name: "Polaroid Land Camera",
    price: "145.00",
  });

  const createResponse = await fetch(`${stack.catalogUrl}/api/items`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Integration test item",
      category: "test",
      label: "Test",
      price: 12.5,
      icon: "T",
      description: "Created by the catalog integration test",
    }),
  });
  assert.equal(createResponse.status, 201);
  const createdItem = await createResponse.json();
  createdItemId = createdItem.id;
  expect(createdItem).toMatchObject({
    name: "Integration test item",
    price: "12.50",
  });

  const updatedDetails = {
    name: "Updated integration item",
    category: "design",
    label: "Design",
    price: 12.5,
    icon: "U",
    description: "Updated by the catalog integration test",
  };
  const updateResponse = await fetch(`${stack.catalogUrl}/api/items/${createdItemId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(updatedDetails),
  });
  assert.equal(updateResponse.status, 200);
  expect(await updateResponse.json()).toMatchObject({
    id: createdItemId,
    ...updatedDetails,
    price: "12.50",
  });

  const deleteResponse = await fetch(`${stack.catalogUrl}/api/items/${createdItemId}`, {
    method: "DELETE",
  });
  assert.equal(deleteResponse.status, 204);
  createdItemId = undefined;

  const missingResponse = await fetch(`${stack.catalogUrl}/api/items/${createdItem.id}`);
  assert.equal(missingResponse.status, 404);
  expect(await missingResponse.json()).toEqual({ error: "Item not found" });
});
