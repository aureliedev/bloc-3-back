const crypto = require("node:crypto");

const jwksUrl =
  process.env.KEYCLOAK_JWKS_URL ||
  "http://localhost:8180/realms/collector-shop/protocol/openid-connect/certs";
const issuer =
  process.env.KEYCLOAK_ISSUER ||
  "http://localhost:8180/realms/collector-shop";
const audience = process.env.KEYCLOAK_AUDIENCE || "collector-api";
let cachedKeys;
let keysExpireAt = 0;

class AuthenticationError extends Error {
  constructor(message, status = 401) {
    super(message);
    this.status = status;
  }
}

async function getSigningKeys(forceRefresh = false) {
  if (!forceRefresh && cachedKeys && Date.now() < keysExpireAt) {
    return cachedKeys;
  }

  let response;
  try {
    response = await fetch(jwksUrl, { signal: AbortSignal.timeout(3000) });
  } catch {
    throw new AuthenticationError("Identity provider unavailable", 503);
  }
  if (!response.ok) {
    throw new AuthenticationError("Identity provider unavailable", 503);
  }

  let jwks;
  try {
    jwks = await response.json();
  } catch {
    throw new AuthenticationError("Identity provider unavailable", 503);
  }
  if (!jwks || typeof jwks !== "object" || !Array.isArray(jwks.keys)) {
    throw new AuthenticationError("Identity provider unavailable", 503);
  }
  cachedKeys = jwks.keys;
  keysExpireAt = Date.now() + 5 * 60 * 1000;
  return cachedKeys;
}

function decodePart(part) {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

async function verifyAccessToken(token) {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new AuthenticationError("Invalid access token");
  }

  let header;
  let claims;
  try {
    header = decodePart(parts[0]);
    claims = decodePart(parts[1]);
  } catch {
    throw new AuthenticationError("Invalid access token");
  }
  if (
    !header ||
    typeof header !== "object" ||
    Array.isArray(header) ||
    !claims ||
    typeof claims !== "object" ||
    Array.isArray(claims)
  ) {
    throw new AuthenticationError("Invalid access token");
  }
  if (header.alg !== "RS256" || typeof header.kid !== "string") {
    throw new AuthenticationError("Unsupported access token");
  }

  let key = (await getSigningKeys()).find((candidate) => candidate.kid === header.kid);
  if (!key) {
    key = (await getSigningKeys(true)).find((candidate) => candidate.kid === header.kid);
  }
  if (!key) {
    throw new AuthenticationError("Invalid access token");
  }

  let validSignature = false;
  try {
    const publicKey = crypto.createPublicKey({ key, format: "jwk" });
    validSignature = crypto.verify(
      "RSA-SHA256",
      Buffer.from(`${parts[0]}.${parts[1]}`),
      publicKey,
      Buffer.from(parts[2], "base64url"),
    );
  } catch {
    throw new AuthenticationError("Invalid access token");
  }

  const now = Math.floor(Date.now() / 1000);
  const tokenAudiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (
    !validSignature ||
    claims.iss !== issuer ||
    !tokenAudiences.includes(audience) ||
    typeof claims.sub !== "string" ||
    !claims.sub ||
    typeof claims.exp !== "number" ||
    claims.exp <= now - 30 ||
    (typeof claims.nbf === "number" && claims.nbf > now + 30)
  ) {
    throw new AuthenticationError("Invalid access token");
  }
  return claims.sub;
}

async function authenticate(request) {
  const authorization = request.headers.authorization || "";
  const match = authorization.match(/^Bearer (.+)$/i);
  if (!match) {
    throw new AuthenticationError("Bearer token required");
  }
  return verifyAccessToken(match[1]);
}

module.exports = { authenticate, AuthenticationError };
