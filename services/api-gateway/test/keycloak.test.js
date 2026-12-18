const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const server = http.createServer((request, response) => {
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ keys: [publicJwk] }));
});
const keyPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicJwk = {
  ...keyPair.publicKey.export({ format: "jwk" }),
  kid: "test-key",
  alg: "RS256",
  use: "sig",
};
let authenticate;
let AuthenticationError;
let issuer;

beforeAll(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  issuer = "http://identity.test/realms/test";
  process.env.KEYCLOAK_JWKS_URL = `http://127.0.0.1:${port}/jwks`;
  process.env.KEYCLOAK_ISSUER = issuer;
  process.env.KEYCLOAK_AUDIENCE = "collector-api";
  ({
    authenticate,
    AuthenticationError,
  } = require("../src/keycloak"));
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

function createToken(claimOverrides = {}, signingKey = keyPair.privateKey) {
  const header = Buffer.from(
    JSON.stringify({ alg: "RS256", kid: "test-key" }),
  ).toString("base64url");
  const claims = Buffer.from(
    JSON.stringify({
      iss: issuer,
      aud: "collector-api",
      sub: "test-user",
      exp: Math.floor(Date.now() / 1000) + 60,
      ...claimOverrides,
    }),
  ).toString("base64url");
  const content = `${header}.${claims}`;
  const signature = crypto
    .sign("RSA-SHA256", Buffer.from(content), signingKey)
    .toString("base64url");
  return `${content}.${signature}`;
}

function requestWithToken(token) {
  return { headers: { authorization: `Bearer ${token}` } };
}

const isAuthenticationError = (error) => error instanceof AuthenticationError;

test("accepts a configured role and returns the verified subject", async () => {
  assert.deepEqual(
    await authenticate(
      requestWithToken(createToken({ realm_access: { roles: ["vendeur"] } })),
      ["admin", "vendeur"],
    ),
    { userId: "test-user", role: "vendeur" },
  );
  assert.deepEqual(
    await authenticate(
      requestWithToken(createToken({ realm_access: { roles: ["admin"] } })),
      ["admin", "vendeur"],
    ),
    { userId: "test-user", role: "admin" },
  );
  assert.deepEqual(
    await authenticate(
      requestWithToken(createToken({ realm_access: { roles: ["vendeur", "admin"] } })),
      ["vendeur", "admin"],
    ),
    { userId: "test-user", role: "admin" },
  );
  assert.deepEqual(
    await authenticate(
      requestWithToken(createToken({ realm_access: { roles: ["acheteur"] } })),
      ["acheteur"],
    ),
    { userId: "test-user", role: "acheteur" },
  );
  await assert.rejects(
    authenticate(
      requestWithToken(createToken({ realm_access: { roles: ["acheteur"] } })),
      ["admin", "vendeur"],
    ),
    (error) =>
      error instanceof AuthenticationError &&
      error.status === 403 &&
      error.message === "Required role missing",
  );
  await assert.rejects(
    authenticate(
      requestWithToken(createToken({ realm_access: { roles: ["admin"] } })),
      ["vendeur"],
    ),
    (error) => error instanceof AuthenticationError && error.status === 403,
  );
  await assert.rejects(
    authenticate(requestWithToken(createToken()), ["vendeur"]),
    (error) => error instanceof AuthenticationError && error.status === 403,
  );
});

test("enforces route roles and forwards verified identity for catalog mutations", async () => {
  let forwarded;
  const catalogServer = http.createServer((request, response) => {
    forwarded = request.headers;
    response.writeHead(204);
    response.end();
  });
  await new Promise((resolve) => catalogServer.listen(0, "127.0.0.1", resolve));
  const { createGatewayServer } = require("../src/server");
  const gateway = await createGatewayServer({
    CATALOG_URL: `http://127.0.0.1:${catalogServer.address().port}`,
  });
  await new Promise((resolve) => gateway.server.listen(0, "127.0.0.1", resolve));
  try {
    const baseUrl = `http://127.0.0.1:${gateway.server.address().port}`;
    for (const [method, path] of [["POST", "/api/items"], ["PUT", "/api/items/1"], ["DELETE", "/api/items/1"]]) {
      for (const [roles, expectedRole] of [[["vendeur"], "vendeur"], [["admin"], "admin"], [["vendeur", "admin"], "admin"]]) {
        const response = await fetch(`${baseUrl}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${createToken({ sub: "real-id", realm_access: { roles } })}`,
            "X-User-Id": "other-id",
            "X-User-Role": "admin",
          },
        });
        assert.equal(response.status, 204);
        assert.equal(forwarded["x-user-id"], "real-id");
        assert.equal(forwarded["x-user-role"], expectedRole);
      }
      const forbidden = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${createToken({ realm_access: { roles: ["acheteur"] } })}`,
        },
      });
      assert.equal(forbidden.status, 403);
    }
  } finally {
    await new Promise((resolve) => gateway.server.close(resolve));
    await new Promise((resolve) => catalogServer.close(resolve));
  }
});

test("rejects a token with an invalid signature", async () => {
  const [header, claims, encodedSignature] = createToken().split(".");
  const signature = Buffer.from(encodedSignature, "base64url");
  signature[0] ^= 0xff;
  await assert.rejects(
    authenticate(
      requestWithToken(
        `${header}.${claims}.${signature.toString("base64url")}`,
      ),
      ["vendeur"],
    ),
    isAuthenticationError,
  );
});

test("rejects a token with the wrong issuer or audience", async () => {
  await assert.rejects(
    authenticate(requestWithToken(createToken({ iss: "http://other.test" })), ["vendeur"]),
    isAuthenticationError,
  );
  await assert.rejects(
    authenticate(requestWithToken(createToken({ aud: "other-api" })), ["vendeur"]),
    isAuthenticationError,
  );
});

test("rejects a missing bearer token", async () => {
  await assert.rejects(
    authenticate({ headers: {} }, ["vendeur"]),
    isAuthenticationError,
  );
});
