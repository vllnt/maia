import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import {
  makeDesktopNodeLifecycle,
  parseLifecycleState,
} from "./node-lifecycle.ts";

void test("the host's tagged records map to lifecycle states", () => {
  assert.deepEqual(
    parseLifecycleState({
      instanceId: "instance_1",
      owner: "desktop",
      pid: 7,
      profile: "default",
      state: "ready",
    }),
    { instanceId: "instance_1", state: "ready" },
  );
  assert.deepEqual(parseLifecycleState({ profile: "x", state: "starting" }), {
    state: "starting",
  });
  assert.deepEqual(parseLifecycleState({ state: "detecting" }), {
    state: "detecting",
  });
  assert.deepEqual(
    parseLifecycleState({ reason: "spawn_failed", state: "failed" }),
    { reason: "spawn_failed", state: "failed" },
  );
});

void test("an unrecognized record is unavailable, never ready", () => {
  const invalid = { reason: "invalid_response", state: "unavailable" };
  assert.deepEqual(parseLifecycleState(), invalid);
  assert.deepEqual(parseLifecycleState({ state: "ready" }), invalid);
  assert.deepEqual(parseLifecycleState({ state: "running" }), invalid);
  assert.deepEqual(parseLifecycleState({ state: "unavailable" }), {
    reason: "unknown",
    state: "unavailable",
  });
});

void test("each command reaches its own native command; a rejection is a typed error", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls: string[] = [];
      const lifecycle = makeDesktopNodeLifecycle((command) => {
        calls.push(command);
        return command === "node_lifecycle_status"
          ? Promise.resolve({ state: "starting" })
          : Promise.reject(new Error("denied"));
      });
      assert.deepEqual(yield* lifecycle.status, { state: "starting" });
      const error = yield* Effect.flip(lifecycle.start);
      assert.equal(error._tag, "NodeLifecycleError");
      assert.deepEqual(calls, [
        "node_lifecycle_status",
        "node_lifecycle_start",
      ]);
    }),
  ));
