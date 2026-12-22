import { describe, expect, it } from "vitest";
import { fetchAccount, withoutLoginFailure } from "../src/account.js";

const GUEST = { status: "guest", providers: [] };

describe("fetchAccount", () => {
  it("takes the server's answer, without providers it has no words for", async () => {
    const body = { status: "member", providers: ["google", "other", "microsoft"] };
    expect(await fetchAccount(async () => Response.json(body))).toEqual({
      status: "member",
      providers: ["google", "microsoft"],
    });
  });

  it("goes on as a guest without login when there is no such server", async () => {
    const answers: (() => Promise<Response>)[] = [
      () => Promise.reject(new TypeError("Failed to fetch")),
      // A static host answers with a page or with an error.
      async () => new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } }),
      async () => new Response("Not Found", { status: 404 }),
      async () => Response.json(null),
      async () => Response.json({ status: "admin", providers: ["google"] }),
      async () => Response.json({ status: "member" }),
    ];
    for (const answer of answers) {
      expect(await fetchAccount(answer)).toEqual(GUEST);
    }
  });
});

describe("withoutLoginFailure", () => {
  it("takes only the mark of a failed login out of the address", () => {
    expect(withoutLoginFailure("http://localhost:8080/?login=failed")).toBe(
      "http://localhost:8080/",
    );
    expect(withoutLoginFailure("http://localhost/?seed=1&login=failed&setup=squads_2")).toBe(
      "http://localhost/?seed=1&setup=squads_2",
    );
    expect(withoutLoginFailure("http://localhost/?seed=1")).toBeNull();
  });
});
