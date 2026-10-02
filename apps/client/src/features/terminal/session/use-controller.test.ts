import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";
import { TestClock } from "effect/testing";

import {
  TerminalClientError,
  unavailableTerminalClient,
} from "../client/index.ts";

import {
  contextRunner,
  controlledResources,
  recordingSession,
} from "./testing/session.ts";
import {
  releaseTerminalControl,
  takeTerminalControl,
} from "./use-controller.ts";

void test("a controller release that outlives its two-second deadline fails closed", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const resources = controlledResources();
      const recorded = recordingSession({
        resources,
        run: yield* contextRunner,
        service: {
          ...unavailableTerminalClient,
          releaseController: () => Effect.never,
        },
      });
      releaseTerminalControl(recorded.input);
      assert.equal(resources.controller, undefined);
      yield* TestClock.adjust("1999 millis");
      assert.deepEqual(recorded.events, ["releaseControl"]);
      yield* TestClock.adjust("1 millis");
      assert.deepEqual(recorded.events, ["releaseControl", "goOffline"]);
      assert.deepEqual(recorded.details, [
        "Releasing node-owned input control…",
        "Input control could not be verified.",
      ]);
      assert.deepEqual(recorded.recoveries, []);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

void test("a controller request reports one bounded failure but nothing once its session aborts", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const run = yield* contextRunner;
      const failing = recordingSession({
        resources: controlledResources(),
        run,
        service: {
          ...unavailableTerminalClient,
          requestController: () =>
            Effect.fail(
              new TerminalClientError({
                message: "native detail must not escape",
                operation: "controller.request",
                reason: "offline",
              }),
            ),
        },
      });
      takeTerminalControl(failing.input);
      yield* Effect.yieldNow;
      assert.deepEqual(failing.events, ["controllerRequested", "goOffline"]);
      assert.deepEqual(failing.details, [
        "Waiting for node-owned input control…",
        "The local Maia node is unavailable.",
      ]);

      const resources = controlledResources();
      const request = { interrupted: false };
      const aborted = recordingSession({
        resources,
        run,
        service: {
          ...unavailableTerminalClient,
          requestController: () =>
            Effect.never.pipe(
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  request.interrupted = true;
                }),
              ),
            ),
        },
      });
      takeTerminalControl(aborted.input);
      resources.abort?.abort();
      yield* TestClock.adjust("10 seconds");
      assert.equal(request.interrupted, true);
      assert.deepEqual(aborted.events, ["controllerRequested"]);
      assert.deepEqual(aborted.details, [
        "Waiting for node-owned input control…",
      ]);
      assert.deepEqual(aborted.recoveries, []);
    }).pipe(Effect.provide(TestClock.layer())),
  ));
