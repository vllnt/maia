import assert from "node:assert/strict";
import test from "node:test";

import { Deferred, Effect, Fiber, Layer } from "effect";

import {
  makeManagedTurnController,
  type ManagedTurnPrepared,
  type ManagedTurnResult,
  ManagedTurnService,
  type ManagedTurnState,
} from "./managed-turn-controller.ts";

void test("manual result retains receipt through progress and read failure; selection fences late completion", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let state: ManagedTurnState = { status: "idle", text: "" };
      const controller = makeManagedTurnController((next) => {
        state = next;
      });
      const late = yield* Deferred.make<ManagedTurnResult>();
      const entered = yield* Deferred.make<boolean>();
      let response: Effect.Effect<ManagedTurnResult, unknown> = Effect.succeed({
        phase: "running",
      });
      const layer = Layer.succeed(ManagedTurnService, {
        prepare: () =>
          Effect.succeed({
            confirm: () =>
              Effect.succeed({ receiptId: "receipt_1", turnId: "turn_1" }),
            summary,
          }),
        show: (target) => {
          assert.deepEqual(target, {
            sessionId: selected.id,
            turnId: "turn_1",
          });
          return response;
        },
      });
      yield* controller.select(selected);
      yield* controller.edit("draft");
      yield* controller.preview().pipe(Effect.provide(layer));
      yield* controller.confirm();
      yield* controller.edit("must not erase");
      yield* controller.cancel();
      assert.equal(state.submission?.receiptId, "receipt_1");
      yield* Effect.forEach(
        [
          "running",
          "completed",
          "failed",
          "outcome-unknown",
          "interrupted",
        ] as const,
        (phase) =>
          Effect.gen(function* () {
            response = Effect.succeed({ phase });
            yield* controller.checkResult().pipe(Effect.provide(layer));
            assert.equal(state.result?.phase, phase);
            assert.equal(state.status, "queued");
          }),
      );
      response = Effect.fail("private stack");
      yield* controller.checkResult().pipe(Effect.provide(layer));
      assert.equal(state.resultRead, "unknown");
      assert.equal(state.submission?.receiptId, "receipt_1");
      assert.doesNotMatch(JSON.stringify(state), /private stack/);
      response = Effect.gen(function* () {
        yield* Deferred.succeed(entered, true);
        return yield* Deferred.await(late);
      });
      const fiber = yield* controller
        .checkResult()
        .pipe(Effect.provide(layer), Effect.forkChild);
      yield* Deferred.await(entered);
      yield* controller.select({ ...selected, id: "session_other" });
      yield* Deferred.succeed(late, {
        phase: "completed",
        text: "stale output",
      });
      yield* Fiber.join(fiber);
      assert.equal(state.result, undefined);
      assert.equal(state.submission?.receiptId, "receipt_1");
      yield* controller.select({ ...selected, revision: "9" });
      yield* controller.newRequest();
      assert.equal(state.status, "idle");
      assert.equal(state.submission, undefined);
    }),
  ));

(["recover", "select", "dispose"] as const).forEach((change) => {
  void test(`receipt read suppresses duplicates and fences ${change}`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        let state: ManagedTurnState = { status: "idle", text: "" };
        let reads = 0;
        let sends = 0;
        const entered = yield* Deferred.make<boolean>();
        const pending = yield* Deferred.make<{
          receiptId: string;
          turnId: string;
        }>();
        const controller = makeManagedTurnController((next) => {
          state = next;
        });
        const layer = Layer.succeed(ManagedTurnService, {
          prepare: () =>
            Effect.succeed({
              confirm: () =>
                Effect.suspend(() => {
                  sends++;
                  return Effect.fail("lost response");
                }),
              recover: () =>
                Effect.gen(function* () {
                  reads++;
                  yield* Deferred.succeed(entered, true);
                  return yield* Deferred.await(pending);
                }),
              summary,
            }),
        });
        yield* controller.select(selected);
        yield* controller.edit("draft");
        yield* controller.preview().pipe(Effect.provide(layer));
        yield* controller.confirm();
        const fiber = yield* controller
          .checkResult()
          .pipe(Effect.provide(layer), Effect.forkChild);
        yield* Deferred.await(entered);
        yield* controller.checkResult().pipe(Effect.provide(layer));
        assert.equal(reads, 1);
        if (change === "select") {
          yield* controller.select({ ...selected, id: "session_other" });
          yield* controller.select(selected);
        } else if (change === "dispose") controller.dispose();
        yield* Deferred.succeed(pending, {
          receiptId: "receipt_1",
          turnId: "turn_1",
        });
        yield* Fiber.join(fiber);
        yield* controller.confirm();
        assert.equal(sends, 1);
        assert.equal(
          state.status,
          change === "recover" ? "queued" : "uncertain",
        );
        assert.equal(
          state.submission?.receiptId,
          change === "recover" ? "receipt_1" : undefined,
        );
        if (change === "select") {
          yield* controller.checkResult().pipe(Effect.provide(layer));
          assert.equal(reads, 1);
        }
      }),
    ));
});

const selected = { id: "session_1", revision: "7", state: "idle" };
const summary = {
  commandId: "command_1",
  expiresAt: "2026-08-10T00:00:00Z",
  revision: "7",
  sessionId: selected.id,
  text: "canonical",
};

void test("explicit preview/confirm queues once; proof stays outside published state", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const states: ManagedTurnState[] = [];
      let sends = 0;
      const controller = makeManagedTurnController((state) =>
        states.push(state),
      );
      const service = Layer.succeed(ManagedTurnService, {
        prepare: (target, text) => {
          assert.deepEqual(target, selected);
          assert.equal(text, "draft");
          return Effect.succeed({
            confirm: () =>
              Effect.sync(() => {
                sends++;
                return { receiptId: "receipt_1", turnId: "turn_1" };
              }),
            summary,
          });
        },
      });
      yield* controller.select(selected);
      yield* controller.edit("draft");
      yield* controller.preview().pipe(Effect.provide(service));
      assert.equal(sends, 0);
      assert.deepEqual(states.at(-1)?.summary, summary);
      assert.equal(JSON.stringify(states).includes("confirm"), false);
      yield* controller.confirm();
      yield* controller.confirm();
      assert.equal(sends, 1);
      assert.equal(states.at(-1)?.status, "queued");
    }),
  ));

(["edit", "select", "cancel", "dispose"] as const).forEach((change) => {
  void test(`late preview fenced by ${change}; duplicate preview suppressed`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const pending = yield* Deferred.make<ManagedTurnPrepared>();
        const entered = yield* Deferred.make<boolean>();
        let calls = 0;
        let sends = 0;
        const states: ManagedTurnState[] = [];
        const controller = makeManagedTurnController((state) =>
          states.push(state),
        );
        const service = Layer.succeed(ManagedTurnService, {
          prepare: () =>
            Effect.gen(function* () {
              calls++;
              yield* Deferred.succeed(entered, true);
              return yield* Deferred.await(pending);
            }),
        });
        yield* controller.select(selected);
        yield* controller.edit("draft");
        const fiber = yield* controller
          .preview()
          .pipe(Effect.provide(service), Effect.forkChild);
        yield* Deferred.await(entered);
        yield* controller.preview().pipe(Effect.provide(service));
        assert.equal(calls, 1);
        switch (change) {
          case "edit":
            yield* controller.edit("changed");
            break;

          case "select":
            yield* controller.select({ ...selected, revision: "8" });
            break;

          case "cancel":
            yield* controller.cancel();
            break;

          case "dispose":
            controller.dispose();
        }
        yield* Deferred.succeed(pending, {
          confirm: () =>
            Effect.sync(() => {
              sends++;
              return { receiptId: "receipt_1", turnId: "turn_1" };
            }),
          summary,
        });
        yield* Fiber.join(fiber);
        yield* controller.confirm();
        assert.equal(sends, 0);
        assert.equal(
          states.some((state) => state.status === "review"),
          false,
        );
      }),
    ));
});

void test("failed send remains uncertain without another dispatch; cancel revokes review", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let sends = 0;
      let state: ManagedTurnState | undefined;
      const controller = makeManagedTurnController((next) => {
        state = next;
      });
      const layer = Layer.succeed(ManagedTurnService, {
        prepare: () =>
          Effect.succeed({
            confirm: () =>
              Effect.suspend(() => {
                sends++;
                return Effect.fail("unknown");
              }),
            summary,
          }),
      });
      yield* controller.select(selected);
      yield* controller.edit("draft");
      yield* controller.preview().pipe(Effect.provide(layer));
      yield* controller.cancel();
      yield* controller.confirm();
      assert.equal(sends, 0);
      yield* controller.preview().pipe(Effect.provide(layer));
      yield* controller.confirm();
      yield* controller.confirm();
      yield* controller.preview().pipe(Effect.provide(layer));
      assert.equal(sends, 1);
      assert.equal(state?.status, "uncertain");
    }),
  ));
