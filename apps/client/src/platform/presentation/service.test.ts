import assert from "node:assert/strict";
import test from "node:test";

import { PresentationApi } from "@maiaos/client-core/presentation";
import { Effect } from "effect";

import { createPlatformPresentationLayer } from "./service.ts";

void test("unavailable native platforms cannot invent presentation data or view identity", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const api = yield* PresentationApi;
      assert.equal((yield* Effect.flip(api.identifier)).reason, "unavailable");
      const result = yield* Effect.flip(
        api.directory({ generation: 1, viewId: "view_one" }),
      );
      assert.equal(result.reason, "unavailable");
    }).pipe(Effect.provide(createPlatformPresentationLayer())),
  ));
