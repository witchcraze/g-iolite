import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { createRequestListener, type Apis } from "./app.js";
import { readServerConfig } from "./config.js";
import { LoginApi } from "./login/loginApi.js";
import { ProfileApi } from "./profileApi.js";
import { openValkeyStore } from "./shortTerm/valkeyStore.js";
import { loadStaticFiles } from "./staticFiles.js";
import { openMariaDbStore } from "./store/mariaDbStore.js";

/** Output of `npm run build:web`, seen from packages/server/dist/. */
const CLIENT_DIR = fileURLToPath(new URL("../../web/dist/app", import.meta.url));

const config = readServerConfig(process.env);
const files = loadStaticFiles(CLIENT_DIR);
// Opened even without login: it keeps the tables at the version this server needs.
const store = config.database === null ? null : await openMariaDbStore(config.database);
const shortTerm = config.login === null ? null : await openValkeyStore(config.login.valkeyHost);

function openApis(): Apis | null {
  if (config.login === null || store === null || shortTerm === null) {
    return null;
  }
  const login = new LoginApi({ ...config.login, store, shortTerm });
  return { login, profile: new ProfileApi(login, store, shortTerm) };
}

const server = createServer(createRequestListener(files, openApis()));

server.listen(config.port, config.host, () => {
  const saving = store === null ? "no database, nothing is saved" : "saving to MariaDB";
  const providers = config.login?.providers.map((p) => p.name).join(", ") ?? "none, guests only";
  console.log(
    `g-iolite server on http://${config.host}:${config.port} (${saving}; login: ${providers})`,
  );
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  // Finishes the open requests; the process ends when nothing is left to do.
  process.once(signal, () =>
    server.close(() => {
      void store?.close();
      void shortTerm?.close();
    }),
  );
}
