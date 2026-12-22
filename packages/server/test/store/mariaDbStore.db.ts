import { openMariaDbStore } from "../../src/store/mariaDbStore.js";
import { describeStore } from "./contract.js";
import { connect, dropAllTables, testDatabase } from "./database.js";

describeStore("MariaDB", async () => {
  const conn = await connect();
  await dropAllTables(conn);
  await conn.end();
  return openMariaDbStore(testDatabase());
});
