import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { clientAddress } from "../src/clientAddress.js";

const from = (remoteAddress: string | undefined, forwarded?: string): IncomingMessage =>
  ({
    socket: { remoteAddress },
    headers: forwarded === undefined ? {} : { "x-forwarded-for": forwarded },
  }) as unknown as IncomingMessage;

describe("the address a request is counted by (#261)", () => {
  it("is that of the connection, whatever the header says, without a proxy of ours", () => {
    expect(clientAddress(from("203.0.113.5", "198.51.100.7"), 0)).toBe("203.0.113.5");
    expect(clientAddress(from("::ffff:203.0.113.5"), 0)).toBe("203.0.113.5");
    expect(clientAddress(from(undefined), 0)).toBe("");
  });

  it("is as many from the end of the header as there are proxies of ours", () => {
    const header = "made up, 198.51.100.7,10.0.0.2";
    expect(clientAddress(from("10.0.0.1", header), 1)).toBe("10.0.0.2");
    expect(clientAddress(from("10.0.0.1", header), 2)).toBe("198.51.100.7");
    // Not an address, too short, or missing: the connection's.
    expect(clientAddress(from("10.0.0.1", header), 3)).toBe("10.0.0.1");
    expect(clientAddress(from("10.0.0.1", header), 4)).toBe("10.0.0.1");
    expect(clientAddress(from("10.0.0.1"), 1)).toBe("10.0.0.1");
  });

  it("is the first half of an IPv6 address, however it is written", () => {
    for (const same of [
      "2001:db8:0:1::5",
      "2001:0DB8::1:0:0:0:9",
      "2001:db8:0:1:ffff:ffff:ffff:ffff",
      "2001:db8:0:1::192.0.2.1",
    ]) {
      expect(clientAddress(from(same), 0), same).toBe("2001:db8:0:1::/64");
    }
    expect(clientAddress(from("2001:db8:0:2::5"), 0)).toBe("2001:db8:0:2::/64");
    expect(clientAddress(from("fe80::1%eth0"), 0)).toBe("fe80:0:0:0::/64");
    expect(clientAddress(from("::1"), 0)).toBe("0:0:0:0::/64");
  });
});
