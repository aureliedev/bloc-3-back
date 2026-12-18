const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const http = require("node:http");
const path = require("node:path");
const { once } = require("node:events");

function runScript(env) {
  const scriptPath = path.resolve(__dirname, "../scripts/test-api-crud.js");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], { env });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
    });
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, output }));
  });
}

test("runs public API checks and skips token-protected operations without tokens", async () => {
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    response.setHeader("Content-Type", "application/json");

    if (request.method === "GET" && request.url === "/api/health") {
      response.end(JSON.stringify({ status: "ok" }));
      return;
    }
    if (request.method === "GET" && request.url === "/api/openapi.json") {
      response.end(JSON.stringify({ openapi: "3.0.3" }));
      return;
    }
    if (request.method === "GET" && request.url === "/api/docs/") {
      response.end("<div id=\"swagger-ui\"></div>");
      return;
    }
    if (request.method === "GET" && request.url === "/metrics") {
      response.end("http_requests_total 1");
      return;
    }
    if (request.method === "GET" && request.url === "/api/items") {
      response.end(
        JSON.stringify([
          { id: 1, price: "145.00" },
          { id: 2, price: "89.00" },
        ]),
      );
      return;
    }
    if (request.method === "GET" && request.url === "/api/items/1") {
      response.end(JSON.stringify({ id: 1, price: "145.00" }));
      return;
    }
    if (
      ["POST", "DELETE", "PUT"].includes(request.method) &&
      request.url.startsWith("/api/items")
    ) {
      response.writeHead(401);
      response.end(JSON.stringify({ error: "Bearer token required" }));
      return;
    }

    response.writeHead(500);
    response.end(JSON.stringify({ error: "Unexpected request" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    const env = { ...process.env, API_BASE_URL: `http://127.0.0.1:${server.address().port}` };
    delete env.CRUD_USER_TOKEN;
    delete env.CRUD_SELLER_TOKEN;
    delete env.CRUD_ADMIN_TOKEN;

    const result = await runScript(env);

    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /SKIP .*CRUD_USER_TOKEN/);
    assert.match(result.output, /SKIP .*CRUD_SELLER_TOKEN/);
    assert.match(result.output, /SKIP .*CRUD_ADMIN_TOKEN/);
    assert.match(result.output, /CRUD API checks passed/);
    assert.deepEqual(requests, [
      "GET /api/health",
      "GET /api/openapi.json",
      "GET /api/docs/",
      "GET /metrics",
      "GET /api/items",
      "GET /api/items/1",
      "POST /api/items",
      "DELETE /api/items/1",
      "PUT /api/items/1",
    ]);
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("cleans up a seller's temporary item when admin deletion fails", async () => {
  const fixture = {
    id: 7,
    name: "Unassigned demo item",
    category: "design",
    label: "Design",
    price: "50.00",
    icon: "A",
    description: "Item de demonstration sans proprietaire.",
  };
  const items = new Map([[7, fixture]]);
  const deleted = [];
  let nextId = 8;
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    const auth = request.headers.authorization;
    const id = Number(request.url.split("/").pop());
    const send = (status, data) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(data === undefined ? "" : JSON.stringify(data));
    };

    if (request.url === "/api/health") return send(200, { status: "ok" });
    if (request.url === "/api/openapi.json") return send(200, { openapi: "3.0.3" });
    if (request.url === "/api/docs/") return response.end("swagger");
    if (request.url === "/metrics") return response.end("http_requests_total 1");
    if (request.method === "GET" && request.url === "/api/items") return send(200, [...items.values()]);
    if (request.method === "GET") return items.has(id) ? send(200, items.get(id)) : send(404, { error: "Item not found" });
    if (!auth) return send(401, { error: "Bearer token required" });
    if (request.method === "POST") {
      if (!body.name) return send(400, { error: "Invalid item" });
      const item = { ...body, id: nextId++, price: body.price.toFixed(2) };
      items.set(item.id, item);
      return send(201, item);
    }
    if (id === 7) {
      if (request.method === "PUT" && auth === "Bearer admin-test") return send(200, fixture);
      return send(404, { error: "Item not found" });
    }
    if (request.method === "PUT") {
      const item = { ...body, id, price: body.price.toFixed(2) };
      items.set(id, item);
      return send(200, item);
    }
    if (auth === "Bearer admin-test") return send(403, { error: "Admin deletion failed" });
    deleted.push(id);
    items.delete(id);
    return send(204);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const result = await runScript({
      ...process.env,
      API_BASE_URL: `http://127.0.0.1:${server.address().port}`,
      CRUD_USER_TOKEN: "",
      CRUD_SELLER_TOKEN: "seller-test",
      CRUD_ADMIN_TOKEN: "admin-test",
    });
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /expected HTTP 204, received 403/);
    assert.deepEqual(deleted, [8, 9]);
    assert.deepEqual([...items.keys()], [7]);
  } finally {
    server.close();
    await once(server, "close");
  }
});
