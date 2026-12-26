import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Result } from "effect";
import { describe, expect } from "vitest";

import { reconcileSessionActivations } from "../../index.js";
import { type LaunchMode, makeInPlaceFixture } from "../testing/in-place.js";

import {
  codex,
  conflictOf,
  counted,
  held,
  lifecycle,
  mint,
  pair,
  pausedFence,
  receipts,
  retryableConflict,
  settingsEdit,
  stopsAfterSwitch,
  submit,
} from "./testing/fence.js";

describe("an in-place switch's fence", () => {
  it.effect.each([
    { launch: false, state: "running", status: "ready" },
    { launch: "stall", state: "starting", status: "launching" },
  ] as const)(
    "refuses a second switch and an edit while a relaunch holds it, and the relaunch ends $state/$status",
    ({ launch, state, status }) =>
      Effect.gen(function* () {
        let mode: LaunchMode = false;
        const fx = yield* makeInPlaceFixture({ failNextLaunch: () => mode });
        const first = yield* mint(fx, "cmd_a", codex(fx));
        const second = yield* mint(fx, "cmd_b", codex(fx));
        const hold = yield* held(fx);
        mode = launch;

        const [relaunched, refused] = yield* Effect.all(
          [
            submit(hold.services, first),
            Deferred.await(hold.entered).pipe(
              Effect.andThen(
                Effect.all([
                  submit(fx.services, second),
                  settingsEdit(fx, "cmd_edit"),
                ]),
              ),
              Effect.ensuring(Deferred.succeed(hold.release, true)),
            ),
          ],
          { concurrency: 2 },
        );

        expect(Result.isSuccess(relaunched)).toBe(true);
        expect(refused.map(conflictOf)).toMatchObject([
          retryableConflict,
          retryableConflict,
        ]);
        expect(hold.calls()).toBe(1);
        expect(pair(fx)).toEqual({ state, status });
        expect(receipts(fx, ["cmd_a", "cmd_b", "cmd_edit"])).toBe(1);
        expect(stopsAfterSwitch(fx)).toEqual({ stops: 0 });
      }),
  );

  it.effect(
    "releases the fence when the switch is interrupted the moment it takes it",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const relaunch = yield* mint(fx, "cmd_a", codex(fx));
        const paused = yield* pausedFence(fx);
        const switching = yield* Effect.forkChild(
          submit(paused.services, relaunch),
        );
        yield* Deferred.await(paused.fenced);
        const interrupting = yield* Effect.forkChild(
          Fiber.interrupt(switching),
        );
        yield* Effect.yieldNow;
        yield* Deferred.succeed(paused.go, true);
        yield* Fiber.join(interrupting);

        expect(
          fx.rawDb
            .prepare(
              "SELECT switch_fence AS fence FROM sessions WHERE session_id = ?",
            )
            .get(fx.sessionId)?.fence,
        ).toBeNull();
        expect(pair(fx)).toEqual({ state: "stopped", status: "stopped" });
        expect(receipts(fx, ["cmd_a"])).toBe(0);
      }),
  );

  it.effect(
    "leaves one of two relaunches confirmed together running, and never stops it",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const first = yield* mint(fx, "cmd_a", codex(fx));
        const second = yield* mint(fx, "cmd_b", codex(fx));

        const results = yield* Effect.all(
          [submit(fx.services, first), submit(fx.services, second)],
          { concurrency: 2 },
        );

        expect(results.filter(Result.isSuccess)).toHaveLength(1);
        expect(results.filter(Result.isFailure).map(conflictOf)).toMatchObject([
          retryableConflict,
        ]);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
        expect(receipts(fx, ["cmd_a", "cmd_b"])).toBe(1);
        expect(stopsAfterSwitch(fx)).toEqual({ stops: 0 });
      }),
  );

  it.effect.each(["recovering", "stopped"] as const)(
    "refuses to resume a %s Session while a relaunch holds the fence, and the relaunch ends running",
    (start) =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        yield* start === "recovering"
          ? fx.database.claimReadySessionRecovery(fx.sessionId)
          : lifecycle(fx, { commandId: "cmd_stop", method: "session.stop" });
        const relaunch = yield* mint(fx, "cmd_a", codex(fx));
        const hold = yield* held(fx);
        const resumer = counted(fx);

        const [relaunched, resumed] = yield* Effect.all(
          [
            submit(hold.services, relaunch),
            Deferred.await(hold.entered).pipe(
              Effect.andThen(
                lifecycle(
                  fx,
                  { commandId: "cmd_resume", method: "session.resume" },
                  resumer.services,
                ),
              ),
              Effect.ensuring(Deferred.succeed(hold.release, true)),
            ),
          ],
          { concurrency: 2 },
        );

        expect(conflictOf(resumed)).toMatchObject(retryableConflict);
        expect(resumer.calls()).toBe(0);
        expect(Result.isSuccess(relaunched)).toBe(true);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
        expect(receipts(fx, ["cmd_a", "cmd_resume"])).toBe(1);
      }),
  );

  it.effect(
    "lets a person's stop win over a held relaunch, whose late abort never stops the switch after it",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const stale = yield* mint(fx, "cmd_a", codex(fx));
        const hold = yield* held(fx);

        const [abandoned] = yield* Effect.all(
          [
            submit(hold.services, stale),
            Deferred.await(hold.entered).pipe(
              Effect.andThen(
                lifecycle(fx, {
                  commandId: "cmd_stop",
                  method: "session.stop",
                }),
              ),
              Effect.andThen(
                Effect.gen(function* () {
                  expect(pair(fx)).toEqual({
                    state: "stopped",
                    status: "stopped",
                  });
                  const next = yield* mint(fx, "cmd_b", codex(fx));
                  expect(
                    Result.isSuccess(yield* submit(fx.services, next)),
                  ).toBe(true);
                }),
              ),
              Effect.ensuring(Deferred.succeed(hold.release, true)),
            ),
          ],
          { concurrency: 2 },
        );

        expect(conflictOf(abandoned)).toMatchObject({
          code: "storage_conflict",
        });
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
        expect(receipts(fx, ["cmd_a", "cmd_b", "cmd_stop"])).toBe(2);
        expect(stopsAfterSwitch(fx)).toEqual({ stops: 0 });
      }),
  );

  it.effect(
    "clears the fence of a relaunch interrupted in its drain, and stops the Session it fenced",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const interrupted = yield* mint(fx, "cmd_a", codex(fx));
        const hold = yield* held(fx);

        const fiber = yield* Effect.forkChild(
          submit(hold.services, interrupted),
        );
        yield* Deferred.await(hold.entered);
        yield* Fiber.interrupt(fiber);

        expect(pair(fx)).toEqual({ state: "stopped", status: "stopped" });
        expect(receipts(fx, ["cmd_a"])).toBe(0);
        const next = yield* mint(fx, "cmd_b", codex(fx));
        expect(Result.isSuccess(yield* submit(fx.services, next))).toBe(true);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );

  it.effect(
    "finishes a failed relaunch's cleanup when an interruption arrives during it",
    () =>
      Effect.gen(function* () {
        let stops = false;
        const fx = yield* makeInPlaceFixture({ stopResult: () => stops });
        const failing = yield* mint(fx, "cmd_a", codex(fx));
        const entered = yield* Deferred.make<boolean>();
        const gate = yield* Deferred.make<boolean>();
        const { database } = fx.services;
        const slowCleanup = {
          ...fx.services,
          database: {
            ...database,
            inPlaceSwitch: {
              ...database.inPlaceSwitch,
              markStopped: (
                target: Parameters<
                  typeof database.inPlaceSwitch.markStopped
                >[0],
              ) =>
                Deferred.succeed(entered, true).pipe(
                  Effect.andThen(Deferred.await(gate)),
                  Effect.andThen(database.inPlaceSwitch.markStopped(target)),
                ),
            },
          },
        };

        const fiber = yield* Effect.forkChild(submit(slowCleanup, failing));
        yield* Deferred.await(entered);
        yield* Effect.sync(() => {
          fiber.interruptUnsafe();
        });
        yield* Deferred.succeed(gate, true);
        yield* Fiber.await(fiber);

        expect(pair(fx)).toEqual({ state: "stopped", status: "stopped" });
        stops = true;
        const next = yield* mint(fx, "cmd_b", codex(fx));
        expect(Result.isSuccess(yield* submit(fx.services, next))).toBe(true);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );

  it.effect(
    "settles a fence its owner never cleared when the Node reconciles at startup",
    () =>
      Effect.gen(function* () {
        let stops = false;
        const fx = yield* makeInPlaceFixture({ stopResult: () => stops });
        const crashed = yield* mint(fx, "cmd_a", codex(fx));
        const { database } = fx.services;
        const noCleanup = {
          ...fx.services,
          database: {
            ...database,
            inPlaceSwitch: {
              ...database.inPlaceSwitch,
              markStopped: () => Effect.void,
            },
          },
        };
        yield* submit(noCleanup, crashed);

        yield* reconcileSessionActivations(fx.services);

        expect(pair(fx)).toEqual({ state: "stopped", status: "stopped" });
        stops = true;
        const next = yield* mint(fx, "cmd_b", codex(fx));
        expect(Result.isSuccess(yield* submit(fx.services, next))).toBe(true);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );

  it.effect(
    "replays a committed relaunch's receipt to a retry under its command ID",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const relaunch = yield* mint(fx, "cmd_a", codex(fx));

        const first = yield* submit(fx.services, relaunch);
        const retried = yield* submit(fx.services, relaunch);

        if (
          !Result.isSuccess(first) ||
          !Result.isSuccess(retried) ||
          !("receipt" in first.success)
        )
          return yield* Effect.die("Both confirmations should succeed.");
        expect(retried.success).toMatchObject({
          delivery: "duplicate",
          receipt: { receiptId: first.success.receipt.receiptId },
        });
        expect(receipts(fx, ["cmd_a"])).toBe(1);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );

  it.effect(
    "lets a relaunch that failed its drains fence again under its command ID, then accepts an edit",
    () =>
      Effect.gen(function* () {
        let stops = true;
        const fx = yield* makeInPlaceFixture({ stopResult: () => stops });
        yield* lifecycle(fx, { commandId: "cmd_stop", method: "session.stop" });
        const relaunch = yield* mint(fx, "cmd_a", codex(fx));
        stops = false;

        const failed = [
          yield* submit(fx.services, relaunch),
          yield* submit(fx.services, relaunch),
        ];
        stops = true;
        const retried = yield* submit(fx.services, relaunch);
        const edited = yield* settingsEdit(fx, "cmd_edit");

        expect(failed.map(conflictOf)).toMatchObject([
          { code: "saturated" },
          { code: "saturated" },
        ]);
        expect(Result.isSuccess(retried)).toBe(true);
        expect(Result.isSuccess(edited)).toBe(true);
        expect(receipts(fx, ["cmd_a", "cmd_edit"])).toBe(2);
        expect(pair(fx)).toEqual({ state: "running", status: "ready" });
      }),
  );
});
