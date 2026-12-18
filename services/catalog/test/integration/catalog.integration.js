const assert = require("node:assert/strict");
const { TEST_ITEM_ID, startServiceStack } = require("../support/service-stack");
const realm = require("../../../../keycloak/collector-shop-realm.json");

let stack;
let createdItemId;

beforeAll(async () => {
  stack = await startServiceStack();
}, 40000);

afterAll(async () => {
  if (createdItemId) {
    await fetch(`${stack.catalogUrl}/api/items/${createdItemId}`, {
      method: "DELETE",
      headers: { "X-User-Id": "integration-admin", "X-User-Role": "admin" },
    });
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
  const demoSeller = realm.users.find((user) => user.username === "vendeur");
  const seedOwner = await stack.pool.query("SELECT owner_id FROM items WHERE id = $1", [TEST_ITEM_ID]);
  assert.equal(seedOwner.rows[0].owner_id, demoSeller.id);

  const createResponse = await fetch(`${stack.catalogUrl}/api/items`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-User-Id": "integration-seller",
      "X-User-Role": "vendeur",
    },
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
    headers: { "Content-Type": "application/json", "X-User-Id": "integration-seller", "X-User-Role": "vendeur" },
    body: JSON.stringify(updatedDetails),
  });
  assert.equal(updateResponse.status, 200);
  expect(await updateResponse.json()).toMatchObject({
    id: createdItemId,
    ...updatedDetails,
    price: "12.50",
  });

  const forbiddenUpdate = await fetch(`${stack.catalogUrl}/api/items/${createdItemId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-User-Id": "another-seller", "X-User-Role": "vendeur" },
    body: JSON.stringify({ ...updatedDetails, name: "Unauthorized update" }),
  });
  assert.equal(forbiddenUpdate.status, 404);
  const unchanged = await fetch(`${stack.catalogUrl}/api/items/${createdItemId}`);
  assert.equal((await unchanged.json()).name, updatedDetails.name);

  const forbiddenResponse = await fetch(`${stack.catalogUrl}/api/items/${createdItemId}`, {
    method: "DELETE",
    headers: { "X-User-Id": "another-seller", "X-User-Role": "vendeur" },
  });
  assert.equal(forbiddenResponse.status, 404);
  assert.equal((await fetch(`${stack.catalogUrl}/api/items/${createdItemId}`)).status, 200);

  const deleteResponse = await fetch(`${stack.catalogUrl}/api/items/${createdItemId}`, {
    method: "DELETE",
    headers: { "X-User-Id": "integration-seller", "X-User-Role": "vendeur" },
  });
  assert.equal(deleteResponse.status, 204);
  createdItemId = undefined;

  const missingResponse = await fetch(`${stack.catalogUrl}/api/items/${createdItem.id}`);
  assert.equal(missingResponse.status, 404);
  expect(await missingResponse.json()).toEqual({ error: "Item not found" });
});

test("the unassigned demo item cannot be modified or deleted by the demo seller", async () => {
  const seller = realm.users.find((user) => user.username === "vendeur");
  const result = await stack.pool.query(
    "SELECT id, owner_id FROM items WHERE name = $1",
    ["Unassigned demo item"],
  );
  assert.equal(result.rows.length, 1);
  const demoItem = result.rows[0];
  assert.equal(demoItem.owner_id, null);

  const update = await fetch(`${stack.catalogUrl}/api/items/${demoItem.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-User-Id": seller.id, "X-User-Role": "vendeur" },
    body: JSON.stringify({
      name: "Unauthorized update",
      category: "test",
      label: "Test",
      price: 50,
      icon: "T",
      description: "Must not be updated",
    }),
  });
  assert.equal(update.status, 404);
  const deletion = await fetch(`${stack.catalogUrl}/api/items/${demoItem.id}`, {
    method: "DELETE",
    headers: { "X-User-Id": seller.id, "X-User-Role": "vendeur" },
  });
  assert.equal(deletion.status, 404);
  const response = await fetch(`${stack.catalogUrl}/api/items/${demoItem.id}`);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).name, "Unassigned demo item");

  const adminUpdate = await fetch(`${stack.catalogUrl}/api/items/${demoItem.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-User-Id": "integration-admin", "X-User-Role": "admin" },
    body: JSON.stringify({
      name: "Unassigned demo item",
      category: "design",
      label: "Design",
      price: 50,
      icon: "A",
      description: "Item de demonstration sans proprietaire.",
    }),
  });
  assert.equal(adminUpdate.status, 200);
});

test("admin can delete an unassigned item", async () => {
  const result = await stack.pool.query(
    `INSERT INTO items (name, category, label, price, icon, description)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    ["Unassigned test item", "test", "Test", 1, "T", "Created by the integration test"],
  );
  createdItemId = result.rows[0].id;
  const response = await fetch(`${stack.catalogUrl}/api/items/${createdItemId}`, {
    method: "DELETE",
    headers: { "X-User-Id": "integration-admin", "X-User-Role": "admin" },
  });
  assert.equal(response.status, 204);
  createdItemId = undefined;
});

test("admin can update and delete an item belonging to a seller", async () => {
  const createResponse = await fetch(`${stack.catalogUrl}/api/items`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-User-Id": "integration-seller",
      "X-User-Role": "vendeur",
    },
    body: JSON.stringify({
      name: "Admin deletion test",
      category: "test",
      label: "Test",
      price: 1,
      icon: "T",
      description: "Created by the catalog integration test",
    }),
  });
  assert.equal(createResponse.status, 201);
  createdItemId = (await createResponse.json()).id;

  const updateResponse = await fetch(`${stack.catalogUrl}/api/items/${createdItemId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-User-Id": "integration-admin", "X-User-Role": "admin" },
    body: JSON.stringify({
      name: "Updated by admin",
      category: "test",
      label: "Test",
      price: 1,
      icon: "T",
      description: "Updated by the catalog integration test",
    }),
  });
  assert.equal(updateResponse.status, 200);
  assert.equal((await updateResponse.json()).name, "Updated by admin");

  const response = await fetch(`${stack.catalogUrl}/api/items/${createdItemId}`, {
    method: "DELETE",
    headers: { "X-User-Id": "integration-admin", "X-User-Role": "admin" },
  });
  assert.equal(response.status, 204);
  createdItemId = undefined;
});

test("admin can create an item that sellers cannot modify or delete", async () => {
  const body = {
    name: "Admin-owned item",
    category: "test",
    label: "Test",
    price: 1,
    icon: "T",
    description: "Created by the catalog integration test",
  };
  const createResponse = await fetch(`${stack.catalogUrl}/api/items`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-User-Id": "integration-admin", "X-User-Role": "admin" },
    body: JSON.stringify(body),
  });
  assert.equal(createResponse.status, 201);
  createdItemId = (await createResponse.json()).id;
  const owner = await stack.pool.query("SELECT owner_id FROM items WHERE id = $1", [createdItemId]);
  assert.equal(owner.rows[0].owner_id, "integration-admin");

  const sellerUpdate = await fetch(`${stack.catalogUrl}/api/items/${createdItemId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-User-Id": "integration-seller", "X-User-Role": "vendeur" },
    body: JSON.stringify(body),
  });
  assert.equal(sellerUpdate.status, 404);
  const sellerDelete = await fetch(`${stack.catalogUrl}/api/items/${createdItemId}`, {
    method: "DELETE",
    headers: { "X-User-Id": "integration-seller", "X-User-Role": "vendeur" },
  });
  assert.equal(sellerDelete.status, 404);

  const adminDelete = await fetch(`${stack.catalogUrl}/api/items/${createdItemId}`, {
    method: "DELETE",
    headers: { "X-User-Id": "integration-admin", "X-User-Role": "admin" },
  });
  assert.equal(adminDelete.status, 204);
  createdItemId = undefined;
});
