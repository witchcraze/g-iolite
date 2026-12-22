import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { createRequestListener } from "./app.js";
import { readServerConfig } from "./config.js";
import { loadStaticFiles } from "./staticFiles.js";

/** Output of `npm run build:web`, seen from packages/server/dist/. */
const CLIENT_DIR = fileURLToPath(new URL("../../web/dist/app", import.meta.url));

const config = readServerConfig(process.env);
const server = createServer(createRequestListener(loadStaticFiles(CLIENT_DIR)));

server.listen(config.port, config.host, () => {
  console.log(`g-iolite server on http://${config.host}:${config.port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  // Finishes the open requests; the process ends when nothing is left to do.
  process.once(signal, () => server.close());
}
