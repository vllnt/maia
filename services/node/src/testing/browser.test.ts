import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { serveBrowserFixture } from "./browser.js";

/** The fixture's answer to a path, without following a redirect. */
const answerOf = (port: number, path: string) =>
  Effect.promise(() =>
    fetch(`http://127.0.0.1:${String(port)}${path}`, { redirect: "manual" }),
  ).pipe(
    Effect.map((response) => ({
      location: response.headers.get("location") ?? undefined,
      status: response.status,
    })),
  );

describe("the browser fixture", () => {
  it.live(
    "redirects only to its own loopback page, never to a target the request names",
    () =>
      Effect.gen(function* () {
        const { port } = yield* serveBrowserFixture;
        expect(
          yield* answerOf(
            port,
            `/redirect?to=${encodeURIComponent("https://attacker.example/")}`,
          ),
        ).toEqual({ location: undefined, status: 404 });
        expect(yield* answerOf(port, "/redirect/loopback")).toEqual({
          location: `http://127.0.0.1:${String(port)}/`,
          status: 302,
        });
      }).pipe(Effect.scoped),
  );
});
