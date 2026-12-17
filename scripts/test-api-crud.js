const apiBaseUrl = new URL(process.env.API_BASE_URL || "http://localhost:3000");
const buyerToken = process.env.CRUD_USER_TOKEN;
const sellerToken = process.env.CRUD_SELLER_TOKEN;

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
  let createdItemId;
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
      const createdItem = await request("POST", "/api/items", {
        token: sellerToken,
        body: newItem,
        expectedStatus: 201,
      });
      assert(Number.isInteger(createdItem.id), "Item creation did not return an ID");
      createdItemId = createdItem.id;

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
      createdItemId = undefined;
    } else {
      skip("Seller item CRUD and price update", "CRUD_SELLER_TOKEN");
    }
  } catch (error) {
    failure = error;
  }

  if (createdItemId) {
    try {
      await request("DELETE", `/api/items/${createdItemId}`, {
        token: sellerToken,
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
