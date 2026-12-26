import { IncomingMessage } from "node:http";
import { Socket } from "node:net";

import { NODE_API_PRINCIPAL_HEADER } from "@maiaos/protocol";
import { Effect, Exit } from "effect";
import { describe, expect, it } from "vitest";

import { post, withServer } from "../testing/server-fixture.js";

import { hasNoBrowserAuthority, pairingSecret } from "./index.js";

const requestWith = (
  headers: Readonly<Record<string, string>>,
): IncomingMessage => {
  const request = new IncomingMessage(new Socket());
  request.headers = { ...headers };
  request.headersDistinct = Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name, [value]]),
  );
  return request;
};

const settle = (request: IncomingMessage, encoded: string) =>
  Effect.runPromise(Effect.exit(pairingSecret(request, encoded)));

describe("Node API HTTP routes", () => {
  it("answers an authenticated operation and refuses a wrong bearer or browser authority", () =>
    Effect.runPromise(
      withServer((origin) =>
        Effect.promise(async () => {
          const accepted = await post(origin);
          expect(accepted.status).toBe(200);
          expect(accepted.headers.get("cache-control")).toBe("no-store");
          expect(await accepted.json()).toMatchObject({
            correlationId: "request_http_01",
            payload: { ok: true },
          });

          const wrongBearer = await post(origin, {
            credential: "x".repeat(43),
          });
          expect(wrongBearer.status).toBe(401);

          const browser = await post(origin, {
            extraHeaders: [["origin", "https://attacker.example"]],
          });
          expect(browser.status).toBe(401);
        }),
      ),
    ));

  it("names a browser request by origin, cookie or fetch metadata", () => {
    expect(hasNoBrowserAuthority(requestWith({}))).toBe(true);
    Object.entries({
      cookie: "ambient=true",
      origin: "https://attacker.example",
      "sec-fetch-site": "cross-site",
    }).forEach(([name, value]) => {
      expect(hasNoBrowserAuthority(requestWith({ [name]: value }))).toBe(false);
    });
  });

  it("takes one canonical pairing secret and refuses the rest", async () => {
    const canonical = "A".repeat(43);

    expect(await settle(requestWith({}), canonical)).toEqual(
      Exit.succeed(canonical),
    );
    const shortSecret = await settle(requestWith({}), "A".repeat(42));
    expect(Exit.isFailure(shortSecret)).toBe(true);
    const trailingBits = await settle(requestWith({}), `${"A".repeat(42)}B`);
    expect(Exit.isFailure(trailingBits)).toBe(true);
    const stacked = await settle(
      requestWith({ [NODE_API_PRINCIPAL_HEADER]: "principal_stacked" }),
      canonical,
    );
    expect(Exit.isFailure(stacked)).toBe(true);
  });
});
