import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { makeCliNodeOperations } from "../local-node/index.js";
import { runWithCliServices, testEnvironment } from "../testing/cli.js";

import { makeSessionClient } from "./client.js";

const { createSession } = makeSessionClient(makeCliNodeOperations());

void test("rejects invalid session creation before local-node discovery", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const result = yield* createSession({
        workspaceId: "invalid workspace",
      });

      assert.equal(result.ok, false);
      assert.equal(result.error.code, "invalid_argument");
    }).pipe(Effect.provide(testEnvironment([["MAIA_CLI_TEST_MODE", "1"]]))),
  ));
