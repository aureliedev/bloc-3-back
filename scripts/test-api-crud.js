const apiBaseUrl = new URL(process.env.API_BASE_URL || "http://localhost:3000");
const userToken = process.env.CRUD_USER_TOKEN;
const adminToken = process.env.CRUD_ADMIN_TOKEN;

if (!["http:", "https:"].includes(apiBaseUrl.protocol)) {
  throw new Error("API_BASE_URL must use HTTP or HTTPS");
}

async function request(method, path, { token, body, expectedStatus }) {
  const headers = { Accept: "application/json" };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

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
  if (!condition) {
    throw new Error(message);
  }
}

async function main() {
  let cartMayContainTestRows = false;
  let restoreItemPrice = null;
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
    assert(Array.isArray(items) && items.length >= 2, "Expected at least two catalog items");
    const [item, secondItem] = items;

    const itemDetails = await request("GET", `/api/items/${item.id}`, {
      expectedStatus: 200,
    });
    assert(
      String(itemDetails.id) === String(item.id),
      "Catalog item detail did not match the requested item",
    );

    await request("GET", "/api/cart", { expectedStatus: 401 });
    if (userToken) {
      const initialCart = await request("GET", "/api/cart", {
        token: userToken,
        expectedStatus: 200,
      });
      assert(Array.isArray(initialCart), "Cart response was not an array");
      assert(
        initialCart.length === 0,
        "The test user's cart must be empty; use a dedicated test account to avoid deleting existing cart data.",
      );

      cartMayContainTestRows = true;
      const firstLine = await request("POST", "/api/cart", {
        token: userToken,
        body: { itemId: item.id },
        expectedStatus: 201,
      });
      const secondLine = await request("POST", "/api/cart", {
        token: userToken,
        body: { itemId: secondItem.id },
        expectedStatus: 201,
      });
      assert(Number.isInteger(firstLine.id), "First cart line did not return an ID");
      assert(Number.isInteger(secondLine.id), "Second cart line did not return an ID");

      const cartAfterCreate = await request("GET", "/api/cart", {
        token: userToken,
        expectedStatus: 200,
      });
      assert(cartAfterCreate.length === 2, "Cart did not contain both created lines");
      const cartLineIds = new Set(cartAfterCreate.map((line) => String(line.id)));
      assert(
        cartLineIds.has(String(firstLine.id)) &&
          cartLineIds.has(String(secondLine.id)),
        "Cart read did not return the created line IDs",
      );

      await request("DELETE", `/api/cart/${firstLine.id}`, {
        token: userToken,
        expectedStatus: 204,
      });
      const cartAfterLineDelete = await request("GET", "/api/cart", {
        token: userToken,
        expectedStatus: 200,
      });
      assert(
        cartAfterLineDelete.length === 1 &&
          String(cartAfterLineDelete[0].id) === String(secondLine.id),
        "Deleting one cart line did not preserve the other line",
      );

      await request("DELETE", "/api/cart", {
        token: userToken,
        expectedStatus: 204,
      });
      const cartAfterClear = await request("GET", "/api/cart", {
        token: userToken,
        expectedStatus: 200,
      });
      assert(cartAfterClear.length === 0, "Clearing the cart did not remove all lines");
      cartMayContainTestRows = false;

      const originalPrice = Number(itemDetails.price);
      assert(Number.isFinite(originalPrice), "Catalog item has an invalid price");
      const updatedPrice = Number((originalPrice + 0.01).toFixed(2));
      const priceQuery = new URLSearchParams({
        price: updatedPrice.toFixed(2),
      }).toString();
      await request("PUT", `/api/items/${item.id}/price?${priceQuery}`, {
        token: userToken,
        expectedStatus: 403,
      });
    } else {
      skip("Cart CRUD and non-admin price authorization check", "CRUD_USER_TOKEN");
    }

    if (adminToken) {
      const originalPrice = Number(itemDetails.price);
      assert(Number.isFinite(originalPrice), "Catalog item has an invalid price");
      const updatedPrice = Number((originalPrice + 0.01).toFixed(2));
      const priceQuery = new URLSearchParams({
        price: updatedPrice.toFixed(2),
      }).toString();

      restoreItemPrice = { id: item.id, price: originalPrice.toFixed(2) };
      const updatedItem = await request(
        "PUT",
        `/api/items/${item.id}/price?${priceQuery}`,
        { token: adminToken, expectedStatus: 200 },
      );
      assert(
        Number(updatedItem.price) === updatedPrice,
        "Price update response did not contain the new price",
      );

      const itemAfterUpdate = await request("GET", `/api/items/${item.id}`, {
        expectedStatus: 200,
      });
      assert(
        Number(itemAfterUpdate.price) === updatedPrice,
        "Catalog read did not return the updated price",
      );
    } else {
      skip("Admin price update", "CRUD_ADMIN_TOKEN");
    }
  } catch (error) {
    failure = error;
  }

  const cleanupErrors = [];
  if (cartMayContainTestRows) {
    try {
      await request("DELETE", "/api/cart", {
        token: userToken,
        expectedStatus: 204,
      });
    } catch (error) {
      cleanupErrors.push(error);
    }
  }

  if (restoreItemPrice) {
    try {
      const restoreQuery = new URLSearchParams({
        price: restoreItemPrice.price,
      }).toString();
      await request(
        "PUT",
        `/api/items/${restoreItemPrice.id}/price?${restoreQuery}`,
        { token: adminToken, expectedStatus: 200 },
      );
      const restoredItem = await request(
        "GET",
        `/api/items/${restoreItemPrice.id}`,
        { expectedStatus: 200 },
      );
      assert(
        Number(restoredItem.price) === Number(restoreItemPrice.price),
        "Catalog price could not be restored",
      );
    } catch (error) {
      cleanupErrors.push(error);
    }
  }

  if (failure) {
    console.error("CRUD test failed:", failure);
  }
  for (const error of cleanupErrors) {
    console.error("CRUD cleanup failed:", error);
  }
  if (failure || cleanupErrors.length > 0) {
    process.exitCode = 1;
    return;
  }

  console.log("CRUD API checks passed.");
  if (skipped.length > 0) {
    console.log(`Skipped ${skipped.length} protected check group(s).`);
  }
  if (restoreItemPrice) {
    console.log("The catalog price was restored.");
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
