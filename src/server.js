const http = require("node:http");
const { Pool } = require("pg");

const port = Number(process.env.PORT || 3000);
const allowedOrigins = (process.env.CORS_ORIGIN || "http://localhost:4173")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
const pool = new Pool({
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || "collector",
  password: process.env.DB_PASSWORD || "collector",
  database: process.env.DB_NAME || "collector_shop",
});

function applyCors(request, response) {
  const origin = request.headers.origin;
  if (origin && (allowedOrigins.includes("*") || allowedOrigins.includes(origin))) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
  }
  response.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(payload));
}

async function handleApi(request, response, url) {
  if (url.pathname === "/api/products" && request.method === "GET") {
    const result = await pool.query(
      "SELECT id, name, category, label, price, icon, description FROM products ORDER BY id",
    );
    return sendJson(response, 200, result.rows);
  }

  const productMatch = url.pathname.match(/^\/api\/products\/(\d+)$/);
  if (productMatch && request.method === "GET") {
    const result = await pool.query(
      "SELECT id, name, category, label, price, icon, description FROM products WHERE id = $1",
      [productMatch[1]],
    );
    if (!result.rows[0])
      return sendJson(response, 404, { error: "Produit introuvable" });
    return sendJson(response, 200, result.rows[0]);
  }

  if (url.pathname === "/api/health")
    return sendJson(response, 200, { status: "ok" });
  return sendJson(response, 404, { error: "Route API introuvable" });
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  applyCors(request, response);
  if (request.method === "OPTIONS") {
    response.writeHead(204);
    return response.end();
  }
  try {
    if (url.pathname.startsWith("/api/"))
      return await handleApi(request, response, url);
    sendJson(response, 404, { error: "Route introuvable" });
  } catch (error) {
    console.error(error.message);
    sendJson(response, 503, {
      error: "Base de donnees indisponible",
      details: "Demarrez PostgreSQL avec Docker Compose.",
    });
  }
});

server.listen(port, () =>
  console.log(`API Collector.shop ouverte sur http://localhost:${port}`),
);
