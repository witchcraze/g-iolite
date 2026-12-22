import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { createRequestListener } from "./app.js";
import { readServerConfig } from "./config.js";
import { loadStaticFiles } from "./staticFiles.js";
import { openMariaDbStore } from "./store/mariaDbStore.js";

/** Output of `npm run build:web`, seen from packages/server/dist/. */
const CLIENT_DIR = fileURLToPath(new URL("../../web/dist/app", import.meta.url));

const config = readServerConfig(process.env);
const files = loadStaticFiles(CLIENT_DIR);
// No API uses the store yet: login (#209) and rankings (#210) will. Opening it
// here keeps the tables at the version this server needs.
const store = config.database === null ? null : await openMariaDbStore(config.database);
const server = createServer(createRequestListener(files));

server.listen(config.port, config.host, () => {
  const saving = store === null ? "no database, nothing is saved" : "saving to MariaDB";
  console.log(`g-iolite server on http://${config.host}:${config.port} (${saving})`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  // Finishes the open requests; the process ends when nothing is left to do.
  process.once(signal, () => server.close(() => void store?.close()));
}
