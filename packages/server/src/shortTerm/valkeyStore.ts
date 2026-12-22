import { createClient } from "redis";
import { checkSeconds, type ShortTermStore } from "./shortTermStore.js";

const CONNECT_TIMEOUT_MS = 5_000;
/** An answer later than this counts as none, so no request waits for a stuck Valkey. */
const COMMAND_TIMEOUT_MS = 2_000;
const MAX_RECONNECT_DELAY_MS = 2_000;

/**
 * Connects to Valkey, and fails when it cannot. A connection lost later comes
 * back by itself; until then every call fails at once instead of waiting, so
 * callers can go on without what is kept here (0002 §9.4).
 */
export async function openValkeyStore(host: string, port = 6379): Promise<ShortTermStore> {
  let connected = false;
  const client = createClient({
    socket: {
      host,
      port,
      connectTimeout: CONNECT_TIMEOUT_MS,
      reconnectStrategy: (retries, cause) =>
        connected ? Math.min(100 * 2 ** retries, MAX_RECONNECT_DELAY_MS) : cause,
    },
    disableOfflineQueue: true,
    // rejectInFlight: also give up on a command that was sent and gets no reply.
    commandOptions: { timeout: COMMAND_TIMEOUT_MS, rejectInFlight: true },
  });

  // Without a listener, a lost connection would end the process. One line for
  // each loss: the client reports every failed attempt to come back.
  let lost = false;
  client.on("ready", () => {
    if (lost) {
      console.log("Valkey is back");
    }
    connected = true;
    lost = false;
  });
  client.on("error", (error: Error) => {
    if (connected && !lost) {
      console.error(`lost Valkey: ${error.message}`);
      lost = true;
    }
  });
  await client.connect();

  return {
    async put(key, value, seconds) {
      checkSeconds(seconds);
      await client.set(key, value, { expiration: { type: "EX", value: seconds } });
    },
    async extend(key, seconds) {
      checkSeconds(seconds);
      return client.getEx(key, { type: "EX", value: seconds });
    },
    take: (key) => client.getDel(key),
    async remove(key) {
      await client.del(key);
    },
    async count(key, seconds) {
      checkSeconds(seconds);
      // Both or neither: a count without an end would shut somebody out for good.
      const [count] = await client.multi().incr(key).expire(key, seconds, "NX").execTyped();
      return count;
    },
    async close() {
      // destroy() also ends the attempts to reconnect; nothing here needs a goodbye.
      client.destroy();
    },
  };
}
