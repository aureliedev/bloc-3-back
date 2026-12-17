const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const http = require("node:http");
const path = require("node:path");
const { once } = require("node:events");

test("runs public API checks and skips token-protected operations without tokens", async () => {
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    response.setHeader("Content-Type", "application/json");

    if (request.method === "GET" && request.url === "/api/health") {
      response.end(JSON.stringify({ status: "ok" }));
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
    const scriptPath = path.resolve(__dirname, "../scripts/test-api-crud.js");
    const env = { ...process.env, API_BASE_URL: `http://127.0.0.1:${server.address().port}` };
    delete env.CRUD_USER_TOKEN;
    delete env.CRUD_SELLER_TOKEN;

    const result = await new Promise((resolve, reject) => {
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

    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /SKIP .*CRUD_USER_TOKEN/);
    assert.match(result.output, /SKIP .*CRUD_SELLER_TOKEN/);
    assert.match(result.output, /CRUD API checks passed/);
    assert.deepEqual(requests, [
      "GET /api/health",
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
