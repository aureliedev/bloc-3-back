const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { after, before, test } = require("node:test");
const promClient = require("prom-client");
const { createHttpMetrics } = require("../src/http-metrics");

const registry = new promClient.Registry();
const recordHttpMetrics = createHttpMetrics(registry, "test");
const server = http.createServer((request, response) => {
  recordHttpMetrics(request, response);
  response.writeHead(request.url === "/created" ? 201 : 200);
  response.end();
});

before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

function send(path) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const request = http.get({ host: "127.0.0.1", port, path }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode));
    });
    request.on("error", reject);
  });
}

test("records request count and duration with service, method, and status labels", async () => {
  assert.equal(await send("/created"), 201);

  const metrics = await registry.getMetricsAsJSON();
  const requests = metrics.find((metric) => metric.name === "http_requests_total");
  assert.deepEqual(requests.values[0].labels, {
    service: "test",
    method: "GET",
    status: "201",
  });
  assert.equal(requests.values[0].value, 1);
  const duration = metrics.find((metric) => metric.name === "http_request_duration_seconds");
  assert.equal(
    duration.values.find(
      (value) => value.metricName === "http_request_duration_seconds_count",
    ).value,
    1,
  );
});

test("does not count Prometheus scrapes as application requests", async () => {
  const before = await registry.getSingleMetricAsString("http_requests_total");
  assert.equal(await send("/metrics"), 200);
  assert.equal(
    await registry.getSingleMetricAsString("http_requests_total"),
    before,
  );
});
