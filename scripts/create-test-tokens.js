const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const CLIENT_ID = "collector-front";
const REALM_PATH = "/realms/collector-shop/protocol/openid-connect";
const REDIRECT_URI = "http://localhost:5173/token-helper";
const MAX_REDIRECTS = 10;

function decodeHtmlAttribute(value) {
  return value.replace(/&(?:amp|quot|apos|lt|gt|#\d+|#x[\da-f]+);/gi, (entity) => {
    const named = { "&amp;": "&", "&quot;": '"', "&apos;": "'", "&lt;": "<", "&gt;": ">" };
    if (entity[1] !== "#") return named[entity.toLowerCase()];
    const number = entity.slice(2, -1);
    return String.fromCodePoint(
      number[0].toLowerCase() === "x" ? parseInt(number.slice(1), 16) : Number(number),
    );
  });
}

function getLoginAction(html, baseUrl) {
  const forms = html.match(/<form\b[^>]*>/gi) || [];
  const form = forms.find((tag) => /\bid\s*=\s*["']kc-form-login["']/i.test(tag));
  const action = form?.match(/\saction\s*=\s*(["'])(.*?)\1/i);
  if (!action) throw new Error("Keycloak login form not found");
  const url = new URL(decodeHtmlAttribute(action[2]), baseUrl);
  if (url.origin !== new URL(baseUrl).origin) {
    throw new Error("Keycloak login form points to a different origin");
  }
  return url;
}

function saveCookies(response, cookies) {
  for (const header of response.headers.getSetCookie()) {
    const pair = header.split(";", 1)[0];
    const separator = pair.indexOf("=");
    if (separator > 0) cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
  }
}

async function requestKeycloak(url, options, cookies, origin) {
  if (url.origin !== origin) throw new Error("Unexpected Keycloak redirect");
  const headers = { ...options.headers };
  if (cookies.size) {
    headers.Cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }
  const response = await fetch(url, {
    ...options,
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
  });
  saveCookies(response, cookies);
  return response;
}

async function followRedirects(response, url, cookies, origin) {
  for (let count = 0; count < MAX_REDIRECTS; count += 1) {
    if (![301, 302, 303, 307, 308].includes(response.status)) return { response, url };
    const location = response.headers.get("location");
    if (!location) throw new Error("Keycloak returned a redirect without a location");
    const nextUrl = new URL(location, url);
    const redirect = new URL(REDIRECT_URI);
    if (nextUrl.origin === redirect.origin && nextUrl.pathname === redirect.pathname) {
      return { redirect: nextUrl };
    }
    if (![301, 302, 303].includes(response.status)) {
      throw new Error("Unsupported Keycloak redirect");
    }
    url = nextUrl;
    response = await requestKeycloak(url, { method: "GET" }, cookies, origin);
  }
  throw new Error("Too many Keycloak redirects");
}

async function createToken(keycloakUrl, username, password) {
  const origin = keycloakUrl.origin;
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const state = crypto.randomBytes(32).toString("base64url");
  const cookies = new Map();
  const authorizationUrl = new URL(`${REALM_PATH}/auth`, origin);
  authorizationUrl.search = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: "openid",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });

  let response = await requestKeycloak(authorizationUrl, { method: "GET" }, cookies, origin);
  const login = await followRedirects(response, authorizationUrl, cookies, origin);
  if (!login.response?.ok) throw new Error("Keycloak authorization request failed");
  const action = getLoginAction(await login.response.text(), login.url);
  response = await requestKeycloak(action, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username, password, credentialId: "" }),
  }, cookies, origin);
  const result = await followRedirects(response, action, cookies, origin);
  if (!result.redirect) {
    throw new Error(
      `Keycloak login failed for ${username}; check the credentials and complete any required account actions in the browser`,
    );
  }
  if (result.redirect.searchParams.get("state") !== state) {
    throw new Error("Keycloak returned an invalid authorization state");
  }
  const code = result.redirect.searchParams.get("code");
  if (!code) throw new Error("Keycloak did not return an authorization code");

  const tokenUrl = new URL(`${REALM_PATH}/token`, origin);
  response = await requestKeycloak(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      code,
      code_verifier: verifier,
    }),
  }, cookies, origin);
  if (!response.ok) throw new Error(`Keycloak token exchange failed (HTTP ${response.status})`);
  const resultBody = await response.json();
  if (typeof resultBody.access_token !== "string" || !resultBody.access_token) {
    throw new Error("Keycloak did not return an access token");
  }
  return resultBody.access_token;
}

async function main() {
  const envFile = path.resolve(".env");
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
  const keycloakUrl = new URL(process.env.KEYCLOAK_URL || "http://localhost:8180");
  if (
    !["http:", "https:"].includes(keycloakUrl.protocol) ||
    keycloakUrl.username || keycloakUrl.password ||
    (keycloakUrl.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(keycloakUrl.hostname))
  ) {
    throw new Error("KEYCLOAK_URL must be an HTTPS URL or a local HTTP URL without credentials");
  }
  const buyerPassword = process.env.KEYCLOAK_USER_PASSWORD;
  const sellerPassword = process.env.KEYCLOAK_SELLER_PASSWORD;
  const adminPassword = process.env.KEYCLOAK_ADMIN_ACCOUNT_PASSWORD;
  if (!buyerPassword || !sellerPassword || !adminPassword) {
    throw new Error("Set KEYCLOAK_USER_PASSWORD, KEYCLOAK_SELLER_PASSWORD and KEYCLOAK_ADMIN_ACCOUNT_PASSWORD in .env or the environment");
  }
  const buyerToken = await createToken(keycloakUrl, "user@collector.local", buyerPassword);
  const sellerToken = await createToken(keycloakUrl, "vendeur@collector.local", sellerPassword);
  const adminToken = await createToken(keycloakUrl, "admin@collector.local", adminPassword);
  console.log(JSON.stringify({ buyer: buyerToken, seller: sellerToken, admin: adminToken }, null, 2));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Token creation failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { createToken };
