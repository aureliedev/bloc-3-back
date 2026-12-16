const express = require('express');
const promClient = require('prom-client');
const { Pool } = require('pg');
const { createHttpMetrics, sendPrometheusMetrics } = require('./http-metrics');
const { sendJson } = require('./http-response');
const { createPriceEventProducer } = require('./price-events');

const port = Number(process.env.PORT || 3001);
const ITEM_COLUMNS = 'id, name, category, label, price, icon, description';
const priceEventProducer = createPriceEventProducer();
const metricsRegistry = new promClient.Registry();
promClient.collectDefaultMetrics({ register: metricsRegistry });
const recordHttpMetrics = createHttpMetrics(metricsRegistry, 'catalog');
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || 'catalog',
  password: process.env.DB_PASSWORD || 'catalog',
  database: process.env.DB_NAME || 'collector_catalog',
});

const app = express();
app.disable('x-powered-by');
app.enable('case sensitive routing');
app.enable('strict routing');

app.use((request, response, next) => {
  recordHttpMetrics(request, response);
  next();
});

app.use((request, response, next) => {
  if (request.method === 'OPTIONS') {
    sendJson(response, 404, { error: 'Route not found' });
    return;
  }
  next();
});

app.get('/health', (request, response) => {
  sendJson(response, 200, { status: 'ok' });
});

app.get('/ready', async (request, response) => {
  await pool.query('SELECT 1');
  sendJson(response, 200, { status: 'ready' });
});

app.get('/metrics', async (request, response) => {
  await sendPrometheusMetrics(response, metricsRegistry);
});

app.get('/api/items', async (request, response) => {
  const result = await pool.query(`SELECT ${ITEM_COLUMNS} FROM items ORDER BY id`);
  sendJson(response, 200, result.rows);
});

app.put('/api/items/:itemId/price', async (request, response) => {
  const { itemId } = request.params;
  if (!/^\d+$/.test(itemId)) {
    return sendJson(response, 404, { error: 'Route not found' });
  }

  const price = new URL(request.originalUrl, 'http://localhost').searchParams.get('price');
  const newPrice = price === null ? Number.NaN : Number(price);
  if (
    price === null ||
    price.trim() === '' ||
    !Number.isFinite(newPrice) ||
    newPrice < 0 ||
    Math.round(newPrice * 100) / 100 !== newPrice
  ) {
    return sendJson(response, 400, {
      error: 'A non-negative price with at most two decimals is required',
    });
  }

  const client = await pool.connect();
  try {
    // Serialize price updates while reading the previous price for the event.
    await client.query('BEGIN');
    const currentItem = await client.query('SELECT id, price FROM items WHERE id = $1 FOR UPDATE', [
      itemId,
    ]);
    if (!currentItem.rows[0]) {
      await client.query('ROLLBACK');
      return sendJson(response, 404, { error: 'Item not found' });
    }

    const previousPrice = Number(currentItem.rows[0].price);
    const result = await client.query(
      `UPDATE items
       SET price = $1
       WHERE id = $2
       RETURNING ${ITEM_COLUMNS}`,
      [newPrice, itemId],
    );
    const item = result.rows[0];

    if (previousPrice !== newPrice) {
      await priceEventProducer.publish({
        eventType: 'item.price-changed',
        itemId: item.id,
        previousPrice: previousPrice.toFixed(2),
        newPrice: newPrice.toFixed(2),
      });
    }
    await client.query('COMMIT');
    return sendJson(response, 200, item);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});

app.get('/api/items/:itemId', async (request, response) => {
  const { itemId } = request.params;
  if (!/^\d+$/.test(itemId)) {
    return sendJson(response, 404, { error: 'Route not found' });
  }

  const result = await pool.query(`SELECT ${ITEM_COLUMNS} FROM items WHERE id = $1`, [itemId]);
  if (!result.rows[0]) {
    return sendJson(response, 404, { error: 'Item not found' });
  }
  return sendJson(response, 200, result.rows[0]);
});

app.use((request, response) => {
  sendJson(response, 404, { error: 'Route not found' });
});

app.use((error, request, response, next) => {
  console.error('Catalog service error:', error.message);
  if (response.headersSent) {
    return next(error);
  }
  sendJson(response, error.status || 503, {
    error: error.status ? error.message : 'Catalog service unavailable',
  });
});

if (require.main === module) {
  app.listen(port, () => {
    console.log(`Catalog service listening on port ${port}`);
  });
}

module.exports = { app, pool };
