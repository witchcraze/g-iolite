import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Tests that need MariaDB (#208) or Valkey (#209). They are named *.db.ts, so `npm test` leaves
 * them out; `docker compose run --rm db-test` runs them.
 */
export default defineConfig({
  test: {
    dir: fileURLToPath(new URL(".", import.meta.url)),
    include: ["**/*.db.ts"],
    // The files share one database, and some start by emptying it.
    fileParallelism: false,
  },
});
