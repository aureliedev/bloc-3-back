const apiBaseUrl = new URL(process.env.API_BASE_URL || "http://localhost:3000");
const buyerToken = process.env.CRUD_USER_TOKEN;
const sellerToken = process.env.CRUD_SELLER_TOKEN;
const adminToken = process.env.CRUD_ADMIN_TOKEN;

if (!["http:", "https:"].includes(apiBaseUrl.protocol)) {
  throw new Error("API_BASE_URL must use HTTP or HTTPS");
}

async function request(method, path, { token, body, expectedStatus }) {
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let response;
  try {
    response = await fetch(new URL(path, apiBaseUrl), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
  } catch (error) {
    throw new Error(`${method} ${path} request failed: ${error.message}`, {
      cause: error,
    });
  }

  const content = await response.text();
  let result = null;
  if (content) {
    try {
      result = JSON.parse(content);
    } catch {
      result = content;
    }
  }

  if (response.status !== expectedStatus) {
    const details = content ? `; response: ${content.slice(0, 300)}` : "";
    throw new Error(
      `${method} ${path}: expected HTTP ${expectedStatus}, received ${response.status}${details}`,
    );
  }

  console.log(`PASS ${method} ${path} -> ${response.status}`);
  return result;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  const createdItems = new Map();
  let failure;
  const skipped = [];
  const skip = (description, tokenName) => {
    const message = `${description} (missing ${tokenName})`;
    skipped.push(message);
    console.log(`SKIP ${message}`);
  };

  try {
    const health = await request("GET", "/api/health", { expectedStatus: 200 });
    assert(health.status === "ok", "Gateway health response was not ok");

    const openapi = await request("GET", "/api/openapi.json", { expectedStatus: 200 });
    assert(typeof openapi.openapi === "string", "OpenAPI document is missing its version");
    const docs = await request("GET", "/api/docs/", { expectedStatus: 200 });
    assert(typeof docs === "string" && docs.includes("swagger"), "Swagger UI response was invalid");
    const metrics = await request("GET", "/metrics", { expectedStatus: 200 });
    assert(typeof metrics === "string" && metrics.includes("http_requests_total"), "Gateway metrics response was invalid");

    const items = await request("GET", "/api/items", { expectedStatus: 200 });
    assert(Array.isArray(items) && items.length >= 1, "Expected at least one catalog item");
    const item = items[0];
    const itemDetails = await request("GET", `/api/items/${item.id}`, {
      expectedStatus: 200,
    });
    assert(
      String(itemDetails.id) === String(item.id),
      "Catalog item detail did not match the requested item",
    );

    const newItem = {
      name: "API CRUD test item",
      category: "test",
      label: "Test",
      price: 12.5,
      icon: "T",
      description: "Created by the API CRUD test",
    };
    await request("POST", "/api/items", {
      body: newItem,
      expectedStatus: 401,
    });
    await request("DELETE", `/api/items/${item.id}`, { expectedStatus: 401 });
    await request("PUT", `/api/items/${item.id}`, {
      expectedStatus: 401,
      body: newItem,
    });

    if (buyerToken) {
      await request("POST", "/api/items", {
        token: buyerToken,
        body: newItem,
        expectedStatus: 403,
      });
      await request("DELETE", `/api/items/${item.id}`, {
        token: buyerToken,
        expectedStatus: 403,
      });
      await request("PUT", `/api/items/${item.id}`, {
        token: buyerToken,
        expectedStatus: 403,
        body: newItem,
      });
    } else {
      skip("Buyer authorization checks", "CRUD_USER_TOKEN");
    }

    if (sellerToken) {
      const unassignedItem = items.find((candidate) => candidate.name === "Unassigned demo item");
      assert(unassignedItem, "Expected the seeded Unassigned demo item in the test catalog");
      assert(
        unassignedItem.category === "design" &&
        unassignedItem.label === "Design" &&
        Number(unassignedItem.price) === 50 &&
        unassignedItem.icon === "A" &&
        unassignedItem.description === "Item de demonstration sans proprietaire.",
        "Unassigned demo item does not match the test fixture",
      );
      const unassignedPath = `/api/items/${unassignedItem.id}`;
      const unchangedItem = {
        name: unassignedItem.name,
        category: unassignedItem.category,
        label: unassignedItem.label,
        price: Number(unassignedItem.price),
        icon: unassignedItem.icon,
        description: unassignedItem.description,
      };
      await request("PUT", unassignedPath, {
        token: sellerToken,
        body: unchangedItem,
        expectedStatus: 404,
      });
      await request("DELETE", unassignedPath, { token: sellerToken, expectedStatus: 404 });
      const unassignedAfter = await request("GET", unassignedPath, { expectedStatus: 200 });
      assert(
        JSON.stringify(unassignedAfter) === JSON.stringify(unassignedItem),
        "Unassigned demo item changed during authorization checks",
      );

      await request("POST", "/api/items", {
        token: sellerToken,
        body: { ...newItem, name: "", price: -1 },
        expectedStatus: 400,
      });

      const createdItem = await request("POST", "/api/items", {
        token: sellerToken,
        body: newItem,
        expectedStatus: 201,
      });
      assert(Number.isInteger(createdItem.id), "Item creation did not return an ID");
      const createdItemId = createdItem.id;
      createdItems.set(createdItemId, sellerToken);

      const updatedItemDetails = {
        ...newItem,
        name: "API CRUD test item updated",
        price: 12.51,
      };
      const updatedItem = await request("PUT", `/api/items/${createdItemId}`, {
        token: sellerToken,
        body: updatedItemDetails,
        expectedStatus: 200,
      });
      assert(Number(updatedItem.price) === 12.51, "Item update did not return the new price");
      assert(updatedItem.name === updatedItemDetails.name, "Item update did not return the new name");

      const readItem = await request("GET", `/api/items/${createdItemId}`, {
        expectedStatus: 200,
      });
      assert(
        Number(readItem.price) === 12.51 && readItem.name === updatedItemDetails.name,
        "Catalog read did not return the updated item details",
      );

      await request("DELETE", `/api/items/${createdItemId}`, {
        token: sellerToken,
        expectedStatus: 204,
      });
      createdItems.delete(createdItemId);
      await request("GET", `/api/items/${createdItemId}`, { expectedStatus: 404 });

      if (adminToken) {
        await request("PUT", unassignedPath, {
          token: adminToken,
          body: unchangedItem,
          expectedStatus: 200,
        });
        const adminTestItem = await request("POST", "/api/items", {
          token: sellerToken,
          body: { ...newItem, name: "API admin deletion test item" },
          expectedStatus: 201,
        });
        assert(Number.isInteger(adminTestItem.id), "Item creation did not return an ID");
        createdItems.set(adminTestItem.id, sellerToken);
        const adminUpdate = await request("PUT", `/api/items/${adminTestItem.id}`, {
          token: adminToken,
          body: { ...newItem, name: "Updated by admin" },
          expectedStatus: 200,
        });
        assert(adminUpdate.name === "Updated by admin", "Admin update did not return the new name");
        await request("DELETE", `/api/items/${adminTestItem.id}`, {
          token: adminToken,
          expectedStatus: 204,
        });
        createdItems.delete(adminTestItem.id);
        await request("GET", `/api/items/${adminTestItem.id}`, { expectedStatus: 404 });
      }
    } else {
      skip("Seller CRUD, validation and unassigned-item checks", "CRUD_SELLER_TOKEN");
    }
    if (adminToken) {
      const adminItem = await request("POST", "/api/items", {
        token: adminToken,
        body: { ...newItem, name: "API admin-owned test item" },
        expectedStatus: 201,
      });
      assert(Number.isInteger(adminItem.id), "Admin item creation did not return an ID");
      createdItems.set(adminItem.id, adminToken);
      const adminItemPath = `/api/items/${adminItem.id}`;
      const adminItemDetails = { ...newItem, name: "Updated admin-owned item" };
      const updatedAdminItem = await request("PUT", adminItemPath, {
        token: adminToken,
        body: adminItemDetails,
        expectedStatus: 200,
      });
      assert(updatedAdminItem.name === adminItemDetails.name, "Admin-owned item update failed");
      if (sellerToken) {
        await request("PUT", adminItemPath, {
          token: sellerToken,
          body: adminItemDetails,
          expectedStatus: 404,
        });
        await request("DELETE", adminItemPath, { token: sellerToken, expectedStatus: 404 });
      }
      await request("DELETE", adminItemPath, { token: adminToken, expectedStatus: 204 });
      createdItems.delete(adminItem.id);
      await request("GET", adminItemPath, { expectedStatus: 404 });
    } else {
      skip("Admin item management", "CRUD_ADMIN_TOKEN");
    }
    if (adminToken && !sellerToken) {
      skip("Admin management of a seller's item", "CRUD_SELLER_TOKEN");
    }
  } catch (error) {
    failure = error;
  }

  for (const [createdItemId, ownerToken] of createdItems) {
    try {
      await request("DELETE", `/api/items/${createdItemId}`, {
        token: ownerToken,
        expectedStatus: 204,
      });
    } catch (error) {
      console.error("CRUD cleanup failed:", error);
      failure ??= error;
    }
  }

  if (failure) {
    console.error("CRUD test failed:", failure);
    process.exitCode = 1;
    return;
  }

  console.log("CRUD API checks passed.");
  if (skipped.length > 0) console.log(`Skipped ${skipped.length} protected check group(s).`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
