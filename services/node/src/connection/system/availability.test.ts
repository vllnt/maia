import { it } from "@effect/vitest";
import { Effect, Fiber, Layer } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeUpdateAvailability } from "./availability.js";

const CHECKED_AT = "1970-01-01T00:00:00.000Z";

type Answer = (
  request: HttpClientRequest.HttpClientRequest,
) => "hang" | "network-error" | Response;

/** The service over a registry that answers as `answer` says, and the requests it saw. */
const registry = (answer: Answer) => {
  const seen: HttpClientRequest.HttpClientRequest[] = [];
  const client = HttpClient.make((request) => {
    seen.push(request);
    const response = answer(request);
    if (response === "hang") return Effect.never;
    return response === "network-error"
      ? Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request }),
          }),
        )
      : Effect.succeed(HttpClientResponse.fromWeb(request, response));
  });
  return {
    seen,
    service: makeUpdateAvailability().pipe(
      Effect.provide(Layer.succeed(HttpClient.HttpClient, client)),
    ),
  };
};

const tags = (latest: string) => new Response(JSON.stringify({ latest }));

const byPackage: Answer = (request) =>
  request.url.includes("claude-code") ? tags("2.1.310") : tags("0.164.0");

/** Valid version JSON with `bytes` of padding, so size is the one reason to refuse it. */
const padded = (bytes: number) =>
  JSON.stringify({ latest: "9.9.9", pad: "x".repeat(bytes) });

/** The version a reply gives for Claude Code; Codex always answers well. */
const claudeVersionFrom = (reply: () => Response) =>
  Effect.gen(function* () {
    const { service } = registry((request) =>
      request.url.includes("claude-code") ? reply() : tags("0.164.0"),
    );
    const availability = yield* service;
    return (yield* availability.refresh)["claude-code"]?.version;
  });

describe("update availability", () => {
  it.effect("knows nothing until the registry has been asked", () =>
    Effect.gen(function* () {
      const { seen, service } = registry(byPackage);
      const availability = yield* service;
      expect(yield* availability.cached).toEqual({});
      expect(seen).toEqual([]);
    }),
  );

  it.effect("reads each CLI's newest version from the public registry", () =>
    Effect.gen(function* () {
      const { seen, service } = registry(byPackage);
      const availability = yield* service;
      const found = yield* availability.refresh;
      expect(found).toEqual({
        ["claude-code"]: {
          checkedAt: CHECKED_AT,
          source: "npm-registry",
          version: "2.1.310",
        },
        ["codex-cli"]: {
          checkedAt: CHECKED_AT,
          source: "npm-registry",
          version: "0.164.0",
        },
      });
      expect(yield* availability.cached).toEqual(found);
      expect(seen.map((request) => request.url).toSorted()).toEqual([
        "https://registry.npmjs.org/-/package/@anthropic-ai%2Fclaude-code/dist-tags",
        "https://registry.npmjs.org/-/package/@openai%2Fcodex/dist-tags",
      ]);
      expect(
        seen.every((request) => request.headers.authorization === undefined),
      ).toBe(true);
    }),
  );

  it.effect("leaves out a CLI whose answer is not a version", () =>
    Effect.gen(function* () {
      const { service } = registry((request) =>
        request.url.includes("claude-code")
          ? tags("latest; rm -rf /")
          : tags("0.164.0"),
      );
      const availability = yield* service;
      expect(Object.keys(yield* availability.refresh)).toEqual(["codex-cli"]);
    }),
  );

  it.effect(
    "reports no answer but keeps the last version when a check fails",
    () =>
      Effect.gen(function* () {
        let failing = false;
        const { service } = registry((request) =>
          failing ? "network-error" : byPackage(request),
        );
        const availability = yield* service;
        const first = yield* availability.refresh;
        failing = true;
        expect(yield* availability.refresh).toEqual({});
        expect(yield* availability.cached).toEqual(first);
      }),
  );

  it.effect("ignores a version in a refused answer", () =>
    Effect.gen(function* () {
      const body = JSON.stringify({ latest: "9.9.9" });
      expect(yield* claudeVersionFrom(() => new Response(body))).toBe("9.9.9");
      expect(
        yield* claudeVersionFrom(() => new Response(body, { status: 503 })),
      ).toBeUndefined();
    }),
  );

  it.effect("ignores a version in an answer past the size limit", () =>
    Effect.gen(function* () {
      expect(padded(70_000).length).toBeGreaterThan(64 * 1024);
      expect(yield* claudeVersionFrom(() => new Response(padded(1000)))).toBe(
        "9.9.9",
      );
      expect(
        yield* claudeVersionFrom(() => new Response(padded(70_000))),
      ).toBeUndefined();
    }),
  );

  it.effect("gives up on a registry that never answers after 10 seconds", () =>
    Effect.gen(function* () {
      const { service } = registry((request) =>
        request.url.includes("claude-code") ? "hang" : tags("0.164.0"),
      );
      const availability = yield* service;
      const asking = yield* Effect.forkChild(availability.refresh);
      yield* TestClock.adjust("9 seconds");
      expect(asking.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("1 second");
      const found = yield* Fiber.join(asking);
      expect(Object.keys(found)).toEqual(["codex-cli"]);
    }),
  );
});
