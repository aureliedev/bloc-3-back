const fs = require("node:fs");
const path = require("node:path");
const swaggerUiDist = require("swagger-ui-dist");
const { sendJson } = require("../../../shared/http-response");

const SWAGGER_ASSETS = new Map([
  ["swagger-ui.css", "text/css; charset=utf-8"],
  ["swagger-ui-bundle.js", "application/javascript; charset=utf-8"],
  ["swagger-ui-standalone-preset.js", "application/javascript; charset=utf-8"],
]);

function createSwaggerPage() {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Collector.shop API</title>
    <link rel="stylesheet" href="/api/docs/swagger-ui.css">
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="/api/docs/swagger-ui-bundle.js"></script>
    <script src="/api/docs/swagger-ui-standalone-preset.js"></script>
    <script>
      window.onload = () => SwaggerUIBundle({
        url: "/api/openapi.json",
        dom_id: "#swagger-ui",
        deepLinking: true,
        presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
        layout: "StandaloneLayout"
      });
    </script>
  </body>
</html>`;
}

function serveSwaggerAssets() {
  const assetsDirectory = swaggerUiDist.getAbsoluteFSPath();
  const assets = new Map(
    [...SWAGGER_ASSETS].map(([filename, contentType]) => [
      filename,
      {
        contentType,
        content: fs.readFileSync(path.resolve(assetsDirectory, filename)),
      },
    ]),
  );

  return (request, response, filename) => {
    const asset = assets.get(filename);
    if (!asset) {
      sendJson(response, 404, { error: "Swagger asset not found" });
      return;
    }

    response.writeHead(200, {
      "Content-Type": asset.contentType,
      "Cache-Control": "public, max-age=3600",
    });
    response.end(asset.content);
  };
}

module.exports = { createSwaggerPage, serveSwaggerAssets };
