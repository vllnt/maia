import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { runWithCliServices } from "../../testing/cli.js";

import { newCliIdentifier } from "./index.js";

void test("creates prefixed opaque identifiers", () =>
  runWithCliServices(
    Effect.gen(function* () {
      assert.match(
        yield* newCliIdentifier("command"),
        /^command_[0-9a-f]{32}$/u,
      );
      assert.match(
        yield* newCliIdentifier("request"),
        /^request_[0-9a-f]{32}$/u,
      );
      assert.notEqual(
        yield* newCliIdentifier("request"),
        yield* newCliIdentifier("request"),
      );
    }),
  ));
