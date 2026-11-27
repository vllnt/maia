import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import {
  makeDesktopNodeLifecycle,
  makeDesktopReadySignal,
} from "./node-lifecycle.ts";

/** The host's answer to a command that returns nothing. */
const NOTHING: unknown = JSON.parse("null");

const READY = {
  instanceId: "instance_1",
  owner: "desktop",
  pid: 7,
  profile: "default",
  state: "ready",
};

void test("each command reaches its own native command; a rejection is a typed error", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls: string[] = [];
      const lifecycle = makeDesktopNodeLifecycle((command) => {
        calls.push(command);
        return command === "node_lifecycle_status"
          ? Promise.resolve({ profile: "default", state: "starting" })
          : Promise.reject(new Error("denied"));
      });
      assert.equal((yield* lifecycle.status).state, "starting");
      const error = yield* Effect.flip(lifecycle.start);
      assert.equal(error._tag, "NodeLifecycleError");
      assert.equal(
        error.message,
        "The Desktop host did not answer the lifecycle request.",
      );
      assert.deepEqual(calls, [
        "node_lifecycle_status",
        "node_lifecycle_start",
      ]);
    }),
  ));

void test("the host's ready record reaches the boot gate with its instance, and a record without one is unavailable, never ready", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const ready = yield* makeDesktopNodeLifecycle(() =>
        Promise.resolve(READY),
      ).start;
      assert.equal(ready.state, "ready");
      assert.equal(ready.state === "ready" && ready.instanceId, "instance_1");
      assert.deepEqual(
        yield* makeDesktopNodeLifecycle(() =>
          Promise.resolve({ state: "ready" }),
        ).status,
        { reason: "invalid_response", state: "unavailable" },
      );
    }),
  ));

void test("the ready signal reaches the native desktop_ready command once", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls: string[] = [];
      yield* makeDesktopReadySignal((command) => {
        calls.push(command);
        return Promise.resolve(NOTHING);
      });
      assert.deepEqual(calls, ["desktop_ready"]);
    }),
  ));

void test("a host that refuses the ready signal never fails the renderer", () =>
  Effect.runPromise(
    makeDesktopReadySignal(() => Promise.reject(new Error("denied"))),
  ));
