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
let authenticateSeller;
let authenticateItemDeleter;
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
    authenticateSeller,
    authenticateItemDeleter,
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

test("accepts a valid Keycloak bearer token and returns its subject", async () => {
  assert.equal(await authenticate(requestWithToken(createToken())), "test-user");
});

test("allows item changes only for users with the vendeur realm role", async () => {
  assert.deepEqual(
    await authenticateSeller(
      requestWithToken(createToken({ realm_access: { roles: ["vendeur"] } })),
    ),
    { userId: "test-user", role: "vendeur" },
  );
  await assert.rejects(
    authenticateSeller(
      requestWithToken(createToken({ realm_access: { roles: ["acheteur"] } })),
    ),
    (error) =>
      error instanceof AuthenticationError &&
      error.status === 403 &&
      error.message === "Seller role required",
  );
  await assert.rejects(
    authenticateSeller(
      requestWithToken(createToken({ realm_access: { roles: ["admin"] } })),
    ),
    (error) =>
      error instanceof AuthenticationError &&
      error.status === 403 &&
      error.message === "Seller role required",
  );
});

test("allows admins or sellers to delete items", async () => {
  assert.deepEqual(
    await authenticateItemDeleter(
      requestWithToken(createToken({ realm_access: { roles: ["admin"] } })),
    ),
    { userId: "test-user", role: "admin" },
  );
  assert.deepEqual(
    await authenticateItemDeleter(
      requestWithToken(createToken({ realm_access: { roles: ["vendeur"] } })),
    ),
    { userId: "test-user", role: "vendeur" },
  );
  await assert.rejects(
    authenticateItemDeleter(
      requestWithToken(createToken({ realm_access: { roles: ["acheteur"] } })),
    ),
    (error) =>
      error instanceof AuthenticationError &&
      error.status === 403 &&
      error.message === "Seller or admin role required",
  );
});

test("forwards the verified subject rather than a client-supplied identity", async () => {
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
    const response = await fetch(`http://127.0.0.1:${gateway.server.address().port}/api/items/1`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${createToken({ sub: "real-id", realm_access: { roles: ["vendeur"] } })}`,
        "X-User-Id": "other-id",
        "X-User-Role": "admin",
      },
    });
    assert.equal(response.status, 204);
    assert.equal(forwarded["x-user-id"], "real-id");
    assert.equal(forwarded["x-user-role"], "vendeur");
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
    ),
    isAuthenticationError,
  );
});

test("rejects a token with the wrong issuer or audience", async () => {
  await assert.rejects(
    authenticate(requestWithToken(createToken({ iss: "http://other.test" }))),
    isAuthenticationError,
  );
  await assert.rejects(
    authenticate(requestWithToken(createToken({ aud: "other-api" }))),
    isAuthenticationError,
  );
});

test("rejects a missing bearer token", async () => {
  await assert.rejects(
    authenticate({ headers: {} }),
    isAuthenticationError,
  );
});
