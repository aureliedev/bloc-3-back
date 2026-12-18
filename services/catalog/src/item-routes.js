const express = require("express");
const { z } = require("zod");
const { sendJson } = require("../../../shared/http-response");

// owner_id is returned so clients can tell which items the current seller may edit or delete.
const ITEM_COLUMNS = "id, name, category, label, price, icon, description, owner_id";
const requiredText = z.string().trim().min(1);
const itemSchema = z.object({
  name: requiredText.max(120),
  category: requiredText.max(40),
  label: requiredText.max(80),
  price: z.number().min(0).lt(100000000)
    .refine((value) => Math.round(value * 100) / 100 === value),
  icon: requiredText.refine((value) => [...value].length <= 8),
  description: requiredText,
});

function normalizeItem(body) {
  const result = itemSchema.safeParse(body);
  return result.success ? result.data : null;
}

function registerItemRoutes(app, { pool, priceEventProducer }) {
  app.get("/api/items", async (request, response) => {
    const result = await pool.query(`SELECT ${ITEM_COLUMNS} FROM items ORDER BY id`);
    sendJson(response, 200, result.rows);
  });

  app.post(
    "/api/items",
    express.json({ limit: "100kb", strict: false, type: () => true }),
    async (request, response) => {
      const item = normalizeItem(request.body);
      if (!item) {
        return sendJson(response, 400, { error: "A valid item is required" });
      }

      const ownerId = request.headers["x-user-id"];
      if (!["admin", "vendeur"].includes(request.headers["x-user-role"]) || !ownerId) {
        return sendJson(response, 403, { error: "Seller or admin identity required" });
      }

      const result = await pool.query(
        `INSERT INTO items (name, category, label, price, icon, description, owner_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING ${ITEM_COLUMNS}`,
        [
          item.name,
          item.category,
          item.label,
          item.price,
          item.icon,
          item.description,
          ownerId,
        ],
      );
      return sendJson(response, 201, result.rows[0]);
    },
  );

  app.put(
    "/api/items/:itemId",
    express.json({ limit: "100kb", strict: false, type: () => true }),
    async (request, response) => {
      const { itemId } = request.params;
      if (!/^\d+$/.test(itemId)) {
        return sendJson(response, 404, { error: "Route not found" });
      }

      const item = normalizeItem(request.body);
      if (!item) {
        return sendJson(response, 400, { error: "A valid item is required" });
      }

      const ownerId = request.headers["x-user-id"];
      const role = request.headers["x-user-role"];
      if (!["admin", "vendeur"].includes(role) || !ownerId) {
        return sendJson(response, 403, { error: "Seller or admin identity required" });
      }

      const client = await pool.connect();
      try {
        // Lock the current item to publish a consistent price change event.
        await client.query("BEGIN");
        const currentItem = await client.query(
          "SELECT id, price FROM items WHERE id = $1 AND ($2 = 'admin' OR owner_id = $3) FOR UPDATE",
          [itemId, role, ownerId],
        );
        if (!currentItem.rows[0]) {
          await client.query("ROLLBACK");
          return sendJson(response, 404, { error: "Item not found" });
        }

        const previousPrice = Number(currentItem.rows[0].price);
        const result = await client.query(
          `UPDATE items
           SET name = $1, category = $2, label = $3, price = $4, icon = $5, description = $6
           WHERE id = $7
           RETURNING ${ITEM_COLUMNS}`,
          [item.name, item.category, item.label, item.price, item.icon, item.description, itemId],
        );
        const updatedItem = result.rows[0];

        if (previousPrice !== Number(updatedItem.price)) {
          await priceEventProducer.publish({
            eventType: "item.price-changed",
            itemId: updatedItem.id,
            previousPrice: previousPrice.toFixed(2),
            newPrice: Number(updatedItem.price).toFixed(2),
          });
        }
        await client.query("COMMIT");
        return sendJson(response, 200, updatedItem);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
  );

  app.delete("/api/items/:itemId", async (request, response) => {
    const { itemId } = request.params;
    if (!/^\d+$/.test(itemId)) {
      return sendJson(response, 404, { error: "Route not found" });
    }

    const role = request.headers["x-user-role"];
    const userId = request.headers["x-user-id"];
    if (!["admin", "vendeur"].includes(role) || !userId) {
      return sendJson(response, 403, { error: "Seller or admin identity required" });
    }

    const result = await pool.query(
      `DELETE FROM items
       WHERE id = $1 AND ($2 = 'admin' OR ($2 = 'vendeur' AND owner_id = $3))`,
      [itemId, role, userId],
    );
    if (result.rowCount === 0) {
      return sendJson(response, 404, { error: "Item not found" });
    }
    response.writeHead(204);
    return response.end();
  });

  app.get("/api/items/:itemId", async (request, response) => {
    const { itemId } = request.params;
    if (!/^\d+$/.test(itemId)) {
      return sendJson(response, 404, { error: "Route not found" });
    }

    const result = await pool.query(`SELECT ${ITEM_COLUMNS} FROM items WHERE id = $1`, [itemId]);
    if (!result.rows[0]) {
      return sendJson(response, 404, { error: "Item not found" });
    }
    return sendJson(response, 200, result.rows[0]);
  });
}

module.exports = { normalizeItem, registerItemRoutes };
