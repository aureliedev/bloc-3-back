function readHttpUrl(value, fallback, name) {
  let url;
  try {
    url = new URL(value || fallback);
  } catch {
    throw new Error(`Invalid ${name}: URL is malformed`);
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error(`Invalid ${name}: expected an HTTP(S) URL without credentials`);
  }
  return url;
}

const jwksUrl = readHttpUrl(
  process.env.KEYCLOAK_JWKS_URL,
  "http://localhost:8180/realms/collector-shop/protocol/openid-connect/certs",
  "KEYCLOAK_JWKS_URL",
);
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
    response = await fetch(jwksUrl, {
      signal: AbortSignal.timeout(3000),
      redirect: "error",
    });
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

async function verifyAccessToken(token) {
  const { decodeProtectedHeader, importJWK, jwtVerify } = await import("jose");
  let header;
  try {
    header = decodeProtectedHeader(token);
  } catch {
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

  let claims;
  try {
    const publicKey = await importJWK(key, "RS256");
    ({ payload: claims } = await jwtVerify(token, publicKey, {
      algorithms: ["RS256"],
      audience,
      clockTolerance: 30,
      issuer,
      requiredClaims: ["exp", "sub"],
    }));
  } catch {
    throw new AuthenticationError("Invalid access token");
  }
  if (typeof claims.sub !== "string" || !claims.sub) {
    throw new AuthenticationError("Invalid access token");
  }
  return claims;
}

/** Validates the bearer token and returns the authenticated subject ID. */
async function authenticate(request) {
  return (await getAuthenticatedClaims(request)).sub;
}

function getUserIdentity(claims, role) {
  return {
    userId: claims.sub,
    role,
  };
}

/** Requires the Keycloak realm's seller role in addition to a valid token. */
async function authenticateSeller(request) {
  const claims = await getAuthenticatedClaims(request);
  const realmRoles = claims.realm_access && claims.realm_access.roles;
  if (!Array.isArray(realmRoles) || !realmRoles.includes("vendeur")) {
    throw new AuthenticationError("Seller role required", 403);
  }
  return getUserIdentity(claims, "vendeur");
}

/** Allows sellers to delete their own items and admins to delete any item. */
async function authenticateItemDeleter(request) {
  const claims = await getAuthenticatedClaims(request);
  const realmRoles = claims.realm_access && claims.realm_access.roles;
  if (Array.isArray(realmRoles) && realmRoles.includes("admin")) {
    return getUserIdentity(claims, "admin");
  }
  if (Array.isArray(realmRoles) && realmRoles.includes("vendeur")) {
    return getUserIdentity(claims, "vendeur");
  }
  throw new AuthenticationError("Seller or admin role required", 403);
}

async function getAuthenticatedClaims(request) {
  const authorization = request.headers.authorization || "";
  const match = authorization.match(/^Bearer (.+)$/i);
  if (!match) {
    throw new AuthenticationError("Bearer token required");
  }
  return verifyAccessToken(match[1]);
}

module.exports = {
  authenticate,
  authenticateSeller,
  authenticateItemDeleter,
  AuthenticationError,
};
