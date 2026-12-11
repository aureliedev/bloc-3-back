const promClient = require("prom-client");

/** Records completed request counts and durations, excluding Prometheus scrapes. */
function createHttpMetrics(registry, service) {
  const labelNames = ["service", "method", "status"];
  const requests = new promClient.Counter({
    name: "http_requests_total",
    help: "Total number of completed HTTP requests",
    labelNames,
    registers: [registry],
  });
  const duration = new promClient.Histogram({
    name: "http_request_duration_seconds",
    help: "Duration of completed HTTP requests in seconds",
    labelNames,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [registry],
  });

  return (request, response) => {
    const url = new URL(request.url, "http://localhost");
    if (url.pathname === "/metrics") {
      return;
    }

    const startedAt = process.hrtime.bigint();
    response.once("finish", () => {
      const labels = {
        service,
        method: request.method,
        status: String(response.statusCode),
      };
      requests.inc(labels);
      duration.observe(
        labels,
        Number(process.hrtime.bigint() - startedAt) / 1e9,
      );
    });
  };
}

/** Writes a registry's metrics using Prometheus' content type. */
async function sendPrometheusMetrics(response, registry) {
  response.writeHead(200, { "Content-Type": registry.contentType });
  response.end(await registry.metrics());
}

module.exports = { createHttpMetrics, sendPrometheusMetrics };
