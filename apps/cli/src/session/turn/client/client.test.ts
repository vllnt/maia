import assert from "node:assert/strict";
import test from "node:test";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import type { CliServices } from "../../../command-line/index.js";
import { makeCliNodeOperations } from "../../../local-node/index.js";
import {
  runtimeRootHome,
  runWithCliServices,
  testEnvironment,
} from "../../../testing/cli.js";

import { makeTurnClient } from "./client.js";

const { interruptTurn, sendTurn, showTurnAttachmentPolicy } = makeTurnClient(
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
              ["MAIA_TEST_MODE", "1"],
              ["MAIA_HOME", runtimeRootHome(runtimeRoot)],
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

void test("rejects a send of more files than a turn takes before local-node discovery", () =>
  withTestRuntime(
    Effect.gen(function* () {
      const file = { data: "AAAA", mediaType: "image/png", name: "a.png" };
      const result = yield* sendTurn({
        attachments: Array.from({ length: 5 }, () => file),
        expectedRevision: "1",
        prompt: "Look.",
        sessionId: "session_01",
      });
      assert.equal(result.ok, false);
      assert.equal(result.error.code, "invalid_argument");
      assert.equal(result.recovery, undefined);
    }),
  ));

void test("rejects an invalid Session before it reads the attachment policy", () =>
  withTestRuntime(
    Effect.gen(function* () {
      const result = yield* showTurnAttachmentPolicy("session/invalid");
      assert.equal(result.ok, false);
      assert.equal(result.error.code, "invalid_argument");
    }),
  ));
