const { Pool } = require('pg');
const { createPriceEventProducer } = require("../../../shared/price-events");
const { createCatalogApp } = require("./app");

const pool = new Pool({
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || "catalog",
  password: process.env.DB_PASSWORD || "catalog",
  database: process.env.DB_NAME || "collector_catalog",
});

const priceEventProducer = createPriceEventProducer();
const app = createCatalogApp({ pool, priceEventProducer });
const port = Number(process.env.PORT || 3001);

if (require.main === module) {
  app.listen(port, () => {
    console.log(`Catalog service listening on port ${port}`);
  });
}

module.exports = { app, pool };
