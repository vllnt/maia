import assert from "node:assert/strict";
import test from "node:test";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import type { CliServices } from "../../command-line/index.js";
import { makeCliNodeOperations } from "../../local-node/index.js";
import { runWithCliServices, testEnvironment } from "../../testing/cli.js";

import { makeTurnClient } from "./client.js";

const { interruptTurn, sendTurn, steerTurn } = makeTurnClient(
  makeCliNodeOperations(),
);

/** Runs `program` in CLI test mode against a fresh, removed-after runtime root. */
const withTestRuntime = <TValue, TError>(
  program: Effect.Effect<TValue, TError, CliServices>,
): Promise<TValue> =>
  runWithCliServices(
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const runtimeRoot = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "maia-turn-recovery-",
        });
        return yield* program.pipe(
          Effect.provide(
            testEnvironment([
              ["MAIA_CLI_TEST_MODE", "1"],
              ["MAIA_CLI_TEST_RUNTIME_ROOT", runtimeRoot],
            ]),
          ),
        );
      }),
    ).pipe(Effect.provide(NodeFileSystem.layer)),
  );

void test("rejects invalid turn input before local-node discovery", () =>
  withTestRuntime(
    Effect.gen(function* () {
      const result = yield* sendTurn({
        expectedRevision: "1",
        prompt: "",
        sessionId: "session_01",
      });
      assert.equal(result.ok, false);
      assert.equal(result.error.code, "invalid_argument");
      assert.equal(result.recovery, undefined);
    }),
  ));

void test("rejects invalid turn interrupt input before local-node discovery", () =>
  withTestRuntime(
    Effect.gen(function* () {
      const result = yield* interruptTurn({
        expectedRevision: "1",
        turnId: "turn/invalid",
      });
      assert.equal(result.ok, false);
      assert.equal(result.error.code, "invalid_argument");
      assert.equal(result.recovery, undefined);
    }),
  ));

void test("rejects invalid turn steer input before local-node discovery", () =>
  withTestRuntime(
    Effect.gen(function* () {
      const result = yield* steerTurn({
        expectedRevision: "1",
        prompt: "Use the other API.",
        turnId: "turn/invalid",
      });
      assert.equal(result.ok, false);
      assert.equal(result.error.code, "invalid_argument");
      assert.equal(result.recovery, undefined);
    }),
  ));
