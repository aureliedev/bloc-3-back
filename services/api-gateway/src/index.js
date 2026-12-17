const { createGatewayServer } = require("./server");

if (require.main === module) {
  createGatewayServer()
    .then(({ server, configuration }) => {
      server.listen(configuration.port, () => {
        console.log(`API gateway listening on port ${configuration.port}`);
      });
    })
    .catch((error) => {
      console.error("API gateway failed to start:", error);
      process.exitCode = 1;
    });
}

module.exports = { createGatewayServer };
