const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { after, before, test } = require("node:test");
const { createGatewayServer } = require("../src/api-gateway");

let server;
let catalogServer;
let baseUrl;
let forwardedRequest;

before(async () => {
  catalogServer = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    forwardedRequest = {
      method: request.method,
      url: request.url,
      contentType: request.headers["content-type"],
      authorization: request.headers.authorization,
      userId: request.headers["x-user-id"],
      body: Buffer.concat(chunks).toString(),
    };
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ forwarded: true }));
  });
  catalogServer.listen(0, "127.0.0.1");
  await once(catalogServer, "listening");

  const catalogUrl = `http://127.0.0.1:${catalogServer.address().port}`;
  ({ server } = createGatewayServer({
    CORS_ORIGIN: "https://shop.test",
    CATALOG_URL: catalogUrl,
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await new Promise((resolve, reject) => {
    catalogServer.close((error) => (error ? reject(error) : resolve()));
  });
});

test("serves the gateway health route", async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
});

test("redirects API docs to the Swagger UI route", async () => {
  const response = await fetch(`${baseUrl}/api/docs`, { redirect: "manual" });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/api/docs/");
});

test("handles preflight requests with the configured CORS origin", async () => {
  const response = await fetch(`${baseUrl}/api/cart`, {
    method: "OPTIONS",
    headers: { Origin: "https://shop.test" },
  });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), "https://shop.test");
});

test("returns JSON not-found errors for unmatched gateway routes", async () => {
  const response = await fetch(`${baseUrl}/unknown`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "Route not found" });
});

test("streams JSON bodies through the gateway unchanged", async () => {
  const body = '{ "itemId": 7 }';
  const response = await fetch(`${baseUrl}/api/items?source=test`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer untrusted",
      "X-User-Id": "untrusted",
    },
    body,
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { forwarded: true });
  assert.deepEqual(forwardedRequest, {
    method: "POST",
    url: "/api/items?source=test",
    contentType: "application/json",
    authorization: undefined,
    userId: undefined,
    body,
  });
});

test("does not parse request bodies in the gateway", async () => {
  const response = await fetch(`${baseUrl}/api/items`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{",
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { forwarded: true });
  assert.equal(forwardedRequest.body, "{");
});

test("rejects Swagger asset paths outside the allowlist", async () => {
  const response = await fetch(`${baseUrl}/api/docs/..%2Fpackage.json`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "Route not found" });
});

test("rejects unsafe service URL configuration", () => {
  assert.throws(
    () => createGatewayServer({ CATALOG_URL: "file:///tmp/catalog" }),
    /Invalid CATALOG_URL/,
  );
});
