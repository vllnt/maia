import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { makeCliNodeOperations } from "../local-node/index.js";
import { runWithCliServices, testEnvironment } from "../testing/cli.js";

import { makeTerminalClient } from "./client.js";

const { createTerminal, waitTerminal } = makeTerminalClient(
  makeCliNodeOperations(),
);

void test("rejects invalid terminal creation before local-node discovery", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const result = yield* createTerminal({
        workspaceId: "invalid workspace",
      });

      assert.equal(result.ok, false);
      assert.equal(result.error.code, "invalid_argument");
    }).pipe(Effect.provide(testEnvironment([["MAIA_TEST_MODE", "1"]]))),
  ));

void test("rejects unsafe terminal wait regex before local-node discovery", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const result = yield* waitTerminal({
        pattern: "(a)\\1",
        patternMode: "regex",
        terminalId: "terminal_01",
        until: "pattern",
      });

      assert.equal(result.ok, false);
      assert.equal(result.error.code, "invalid_argument");
    }).pipe(Effect.provide(testEnvironment([["MAIA_TEST_MODE", "1"]]))),
  ));
