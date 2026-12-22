import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";

/**
 * Where a request comes from, for counting (0002 §9.4). `trustedProxies` is how
 * many proxies of our own stand in front of the server. Each adds the address
 * it was called from at the end of X-Forwarded-For, so the player's is that
 * many from the end; what stands before it is whatever the player sent.
 * Without the header, the address is that of the connection.
 */
export function clientAddress(req: IncomingMessage, trustedProxies: number): string {
  const direct = req.socket.remoteAddress ?? "";
  if (trustedProxies === 0) {
    return countedPart(direct);
  }
  const header = req.headers["x-forwarded-for"];
  const forwarded = (Array.isArray(header) ? header.join() : (header ?? "")).split(",");
  const address = forwarded.at(-trustedProxies)?.trim() ?? "";
  return countedPart(isIP(address) === 0 ? direct : address);
}

/** An IPv4 address as it is, and the first 64 bits of an IPv6 one: one line gets all of the rest. */
function countedPart(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped !== null) {
    return mapped[1]!;
  }
  if (isIP(address) !== 6) {
    return address;
  }
  const [head = "", tail] = address.replace(/%.*$/, "").split("::");
  const groups = (part: string): string[] => (part === "" ? [] : part.split(":"));
  const first = groups(head);
  if (tail !== undefined) {
    // An IPv4 address at the end stands for two groups.
    const last = groups(tail).flatMap((g) => (g.includes(".") ? ["0", "0"] : [g]));
    first.push(...new Array<string>(8 - first.length - last.length).fill("0"), ...last);
  }
  return `${first
    .slice(0, 4)
    .map((g) => Number.parseInt(g, 16).toString(16))
    .join(":")}::/64`;
}
