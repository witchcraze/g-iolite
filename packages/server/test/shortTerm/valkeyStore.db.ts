import { connect as connectTo, createServer, type AddressInfo, type Socket } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openValkeyStore } from "../../src/shortTerm/valkeyStore.js";
import { describeShortTermStore } from "./contract.js";

function testHost(): string {
  const host = process.env["VALKEY_HOST"];
  if (!host) {
    throw new Error("run these tests with `docker compose run --rm db-test`");
  }
  return host;
}

describeShortTermStore(
  "Valkey",
  () => openValkeyStore(testHost()),
  (seconds) => sleep(seconds * 1000),
);

describe("a Valkey that is not there", () => {
  afterEach(() => vi.restoreAllMocks());

  it("fails the start instead of trying for ever", async () => {
    await expect(openValkeyStore("127.0.0.1")).rejects.toThrow(/ECONNREFUSED/);
  });

  it("fails each call at once while the connection is lost, and works again after", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const relay = await openRelay();
    const store = await openValkeyStore("127.0.0.1", relay.port);
    try {
      await store.put("cut", "x", 60);

      relay.cut(true);
      await vi.waitFor(() => expect(errors).toHaveBeenCalled());
      const before = performance.now();
      await expect(store.extend("cut", 60)).rejects.toThrow();
      expect(performance.now() - before).toBeLessThan(500);

      relay.cut(false);
      await vi.waitFor(async () => expect(await store.extend("cut", 60)).toBe("x"), 5_000);
      expect(errors).toHaveBeenCalledTimes(1);
    } finally {
      await store.close();
      await relay.close();
    }
  });

  it("gives up on a call that gets no answer", async () => {
    const relay = await openRelay();
    const store = await openValkeyStore("127.0.0.1", relay.port);
    try {
      relay.stall();
      await expect(store.extend("stuck", 60)).rejects.toThrow(/timeout|timed out/i);
    } finally {
      await store.close();
      await relay.close();
    }
  });
});

/** Stands between the client and Valkey, so a test can cut or stall the line. */
async function openRelay() {
  const open = new Set<Socket>();
  const cutAll = (): void => {
    for (const socket of open) {
      socket.destroy();
    }
  };
  let isCut = false;
  const server = createServer((near) => {
    if (isCut) {
      near.destroy();
      return;
    }
    const far = connectTo(6379, testHost());
    for (const socket of [near, far]) {
      open.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => open.delete(socket));
    }
    near.pipe(far).pipe(near);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    cut(value: boolean): void {
      isCut = value;
      if (value) {
        cutAll();
      }
    },
    stall(): void {
      for (const socket of open) {
        socket.unpipe();
        socket.pause();
      }
    },
    async close(): Promise<void> {
      cutAll();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
