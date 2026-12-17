const DEFAULT_PORT = 3000;

function readPort(value) {
  const port = Number(value || DEFAULT_PORT);
  return Number.isInteger(port) && port > 0 ? port : DEFAULT_PORT;
}

function readAllowedOrigins(value) {
  return (value || "http://localhost:5173")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function readServiceUrl(value, fallback, name) {
  const rawValue = value || fallback;
  let url;
  try {
    url = new URL(rawValue);
  } catch {
    throw new Error(`Invalid ${name}: URL is malformed`);
  }

  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error(`Invalid ${name}: expected an HTTP(S) URL without credentials`);
  }

  return url.origin;
}

function createConfiguration(environment = process.env) {
  return {
    port: readPort(environment.PORT),
    catalogUrl: readServiceUrl(environment.CATALOG_URL, "http://localhost:3001", "CATALOG_URL"),
    allowedOrigins: readAllowedOrigins(environment.CORS_ORIGIN),
  };
}

module.exports = { createConfiguration };
