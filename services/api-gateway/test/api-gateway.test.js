const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { createGatewayServer } = require("../src/server");

let server;
let catalogServer;
let baseUrl;
let forwardedRequest;

beforeAll(async () => {
  catalogServer = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    forwardedRequest = {
      method: request.method,
      url: request.url,
      contentType: request.headers["content-type"],
      authorization: request.headers.authorization,
      userId: request.headers["x-user-id"],
      username: request.headers["x-user-name"],
      role: request.headers["x-user-role"],
      body: Buffer.concat(chunks).toString(),
    };
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ forwarded: true }));
  });
  catalogServer.listen(0, "127.0.0.1");
  await once(catalogServer, "listening");

  const catalogUrl = `http://127.0.0.1:${catalogServer.address().port}`;
  ({ server } = await createGatewayServer({
    CORS_ORIGIN: "https://shop.test",
    CATALOG_URL: catalogUrl,
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await new Promise((resolve, reject) => {
    catalogServer.close((error) => (error ? reject(error) : resolve()));
  });
});

test("handles preflight requests with the configured CORS origin", async () => {
  const response = await fetch(`${baseUrl}/api/items`, {
    method: "OPTIONS",
    headers: { Origin: "https://shop.test" },
  });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), "https://shop.test");
});

test.each([
  ["POST", "/api/items"],
  ["DELETE", "/api/items/1"],
  ["PUT", "/api/items/1"],
])("requires a seller token for %s %s", async (method, path) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: method === "POST" ? { "Content-Type": "application/json" } : {},
    body: method === "POST" ? JSON.stringify({}) : undefined,
  });

  assert.equal(response.status, 401);
  expect(await response.json()).toEqual({ error: "Bearer token required" });
});

test("streams JSON bodies through the gateway unchanged", async () => {
  const body = '{ "itemId": 7 }';
  const response = await fetch(`${baseUrl}/api/items/1?source=test`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer untrusted",
      "X-User-Id": "untrusted",
      "X-User-Name": "admin",
      "X-User-Role": "admin",
    },
    body,
  });

  assert.equal(response.status, 200);
  expect(await response.json()).toEqual({ forwarded: true });
  expect(forwardedRequest).toEqual({
    method: "POST",
    url: "/api/items/1?source=test",
    contentType: "application/json",
    authorization: undefined,
    userId: undefined,
    username: undefined,
    role: undefined,
    body,
  });
});

test("rejects Swagger asset paths outside the allowlist", async () => {
  const response = await fetch(`${baseUrl}/api/docs/..%2Fpackage.json`);
  assert.equal(response.status, 404);
  expect(await response.json()).toEqual({ error: "Route not found" });
});

test("rejects unsafe service URL configuration", async () => {
  await assert.rejects(
    () => createGatewayServer({ CATALOG_URL: "file:///tmp/catalog" }),
    /Invalid CATALOG_URL/,
  );
});
