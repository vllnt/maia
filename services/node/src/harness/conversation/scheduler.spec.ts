import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { describe, expect } from "vitest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { makeSessionRuntimeAdmission } from "../../session/runtime/index.js";

import type { ExecutorSessionActivationInput } from "./executor.js";
import {
  activation,
  conversation,
  type Harness,
  harness,
  service,
} from "./testing/scheduler-fixture.js";

const unavailable = makeNodeRuntimeError(
  "native_resume_unavailable",
  "The agent cannot load a recorded session.",
);

const resume: ExecutorSessionActivationInput["request"] = {
  kind: "resume",
  runtimeSessionId: "thread_01",
  runtimeThreadId: "thread_01",
};

/** Reports a rejection before or after start, with an owner that can handle native resume loss. */
const rejected = (
  error: NodeRuntimeError,
  options: { readonly afterStart?: boolean; readonly owned?: boolean } = {},
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const state: Harness = yield* harness;
      const finished = yield* Deferred.make<true>();
      const runtime = yield* service(() =>
        options.afterStart === true
          ? Effect.succeed({
              ...conversation(() => Effect.never),
              failure: Effect.fail(error),
            })
          : Effect.fail(error),
      );
      const base = activation(state, "never");
      yield* runtime.activateSession({
        ...base,
        onFailed: (reason, detail) =>
          base
            .onFailed(reason, detail)
            .pipe(Effect.andThen(Deferred.succeed(finished, true))),
        ...(options.owned === false
          ? {}
          : {
              onResumeUnavailable: Effect.sync(() => {
                state.callbacks.push("resume.unavailable");
              }).pipe(
                Effect.andThen(Deferred.succeed(finished, true)),
                Effect.asVoid,
              ),
            }),
        request: resume,
      });
      yield* Deferred.await(finished);
      return state.callbacks;
    }),
  );

describe("native resume capability handoff", () => {
  it.effect(
    "closes the failed scope and frees its slot before the owner starts fresh",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const state: Harness = yield* harness;
          const events: string[] = [];
          let opens = 0;
          const admission = yield* makeSessionRuntimeAdmission({
            afterRelease: () => Effect.sync(() => events.push("slot.released")),
          });
          const runtime = yield* service(
            () =>
              Effect.gen(function* () {
                opens += 1;
                events.push(`open:${String(opens)}`);
                if (opens > 1)
                  return conversation((input) =>
                    Effect.succeed({
                      requestId: input.requestId,
                      settled: Effect.succeed({ responseText: "fresh answer" }),
                    }),
                  );
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => events.push("scope.closed")),
                );
                return yield* Effect.fail(unavailable);
              }),
            { admission },
          );
          const base = activation(state, "turn.completed");
          yield* runtime.activateSession({
            ...base,
            onFailed: (reason, detail) =>
              base
                .onFailed(reason, detail)
                .pipe(Effect.andThen(Deferred.succeed(state.done, true))),
            onResumeUnavailable: Effect.gen(function* () {
              events.push("resume.unavailable");
              expect(yield* admission.activeSessions).toEqual(new Set());
              yield* runtime.activateSession(base);
            }),
            request: resume,
          });
          // A failed pre-start attempt also wakes this waiter, so the regression
          // fails on its recorded result instead of waiting for a timeout.
          yield* Deferred.await(state.done);
          expect(events).toEqual([
            "open:1",
            "scope.closed",
            "slot.released",
            "resume.unavailable",
            "open:2",
          ]);
          expect(state.callbacks).toContain("activation.started:thread_01");
          expect(
            state.callbacks.some((entry) => entry.includes("failed")),
          ).toBe(false);
        }),
      ),
  );

  it.effect("keeps the ordinary failure path without an owner", () =>
    rejected(unavailable, { owned: false }).pipe(
      Effect.map((callbacks) => {
        expect(callbacks).toEqual(["activation.failed:activation_failed"]);
      }),
    ),
  );

  it.effect.each(["configuration_invalid", "authentication_failed"] as const)(
    "never hands off a %s rejection",
    (code) =>
      rejected(makeNodeRuntimeError(code, "The agent refused.")).pipe(
        Effect.map((callbacks) => {
          expect(callbacks).toEqual(["activation.failed:activation_failed"]);
        }),
      ),
  );

  it.effect("never hands off a failure after the Session starts", () =>
    rejected(unavailable, { afterStart: true }).pipe(
      Effect.map((callbacks) => {
        expect(callbacks).toEqual([
          "activation.started:thread_01",
          "activation.failed:runtime_exited",
        ]);
      }),
    ),
  );

  it.effect("never hands off an error from the onStarted callback", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const state: Harness = yield* harness;
        const runtime = yield* service(() =>
          Effect.succeed(conversation(() => Effect.never)),
        );
        yield* runtime.activateSession({
          ...activation(state, "activation.failed"),
          onResumeUnavailable: Effect.sync(() => {
            state.callbacks.push("resume.unavailable");
          }),
          onStarted: () => Effect.fail(unavailable),
          request: resume,
        });
        yield* Deferred.await(state.done);
        expect(state.callbacks).toEqual([
          "activation.failed:activation_failed",
        ]);
      }),
    ),
  );

  it.effect.each(["stopping", "withdrawn"] as const)(
    "does not restart when %s during cleanup",
    (cancelled) =>
      Effect.scoped(
        Effect.gen(function* () {
          const state: Harness = yield* harness;
          const released = yield* Deferred.make<true>();
          let closed = false;
          const admission = yield* makeSessionRuntimeAdmission({
            afterRelease: () =>
              Deferred.succeed(released, true).pipe(Effect.asVoid),
            stopping: Effect.sync(() => cancelled === "stopping" && closed),
          });
          const runtime = yield* service(
            () =>
              Effect.addFinalizer(() =>
                Effect.sync(() => {
                  closed = true;
                }),
              ).pipe(Effect.andThen(Effect.fail(unavailable))),
            { admission },
          );
          yield* runtime.activateSession({
            ...activation(state, "never"),
            onResumeUnavailable: Effect.sync(() => {
              state.callbacks.push("resume.unavailable");
            }),
            request: resume,
            stillWanted: Effect.sync(
              () => cancelled !== "withdrawn" || !closed,
            ),
          });
          yield* Deferred.await(released);
          yield* Effect.yieldNow;
          expect(state.callbacks).toEqual([]);
        }),
      ),
  );

  it.effect(
    "a Session stop interrupts the handoff while its scope is closing",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const state: Harness = yield* harness;
          const closing = yield* Deferred.make<true>();
          const finishCleanup = yield* Deferred.make<true>();
          const runtime = yield* service(() =>
            Effect.addFinalizer(() =>
              Deferred.succeed(closing, true).pipe(
                Effect.andThen(Deferred.await(finishCleanup)),
              ),
            ).pipe(Effect.andThen(Effect.fail(unavailable))),
          );
          yield* runtime.activateSession({
            ...activation(state, "never"),
            onResumeUnavailable: Effect.sync(() => {
              state.callbacks.push("resume.unavailable");
            }),
            request: resume,
          });
          yield* Deferred.await(closing);
          const stopped = yield* Effect.forkChild(
            runtime.stopSession("session_executor"),
          );
          yield* Effect.yieldNow;
          yield* Deferred.succeed(finishCleanup, true);
          expect(yield* Fiber.join(stopped)).toBe(true);
          expect(state.callbacks).toEqual([]);
        }),
      ),
  );
});
