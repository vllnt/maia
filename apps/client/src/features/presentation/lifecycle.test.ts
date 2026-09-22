import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Ref } from "effect";

import { fault, type Mount, publish, type Snapshot } from "./lifecycle.ts";

const fixture = Effect.gen(function* () {
  const unmounted: Snapshot | undefined = undefined;
  const state = yield* Ref.make<Snapshot | undefined>(unmounted);
  const emit: Mount["emit"] = (next) => {
    Effect.runSync(
      Ref.update(state, (prior) =>
        typeof next === "function" ? next(prior) : next,
      ),
    );
  };
  const current: Snapshot = {
    mount: { active: true, binding: {}, emit },
    state: { generation: 2, status: "ready" },
  };
  yield* Ref.set(state, current);
  return { current, state };
});
void test("a delayed disposed-mount render fault cannot erase a replacement projection", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { current, state } = yield* fixture;
      const old: Snapshot = {
        mount: { active: false, binding: {}, emit: current.mount.emit },
        state: { generation: 1, status: "ready" },
      };
      yield* Effect.sync(() => {
        fault(old);
      });
      assert.equal(yield* Ref.get(state), current);
      assert.equal(current.mount.active, true);
    }),
  ));
void test("a queued React update rechecks disposal before replacing a new mount", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { current, state } = yield* fixture;
      const unpublished: Parameters<Mount["emit"]>[0] = undefined;
      const queued = yield* Ref.make<Parameters<Mount["emit"]>[0]>(unpublished);
      const old: Mount = {
        active: true,
        binding: {},
        emit: (update) => {
          Effect.runSync(Ref.set(queued, update));
        },
      };
      yield* Effect.sync(() => {
        publish(old, { generation: 5, status: "ready" });
        old.active = false;
      });
      const update = yield* Ref.get(queued);
      assert.equal(typeof update, "function");
      if (typeof update !== "function")
        throw new Error("Expected queued update");
      yield* Ref.update(state, update);
      assert.equal(yield* Ref.get(state), current);
    }),
  ));
void test("a current render fault revokes its mount and publishes only one safe failure", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { current, state } = yield* fixture;
      yield* Effect.sync(() => {
        fault(current);
      });
      const failed = yield* Ref.get(state);
      assert.equal(current.mount.active, false);
      assert.deepEqual(failed?.state, {
        generation: 2,
        reason: "invalid",
        status: "error",
      });
      yield* Effect.sync(() => {
        fault(current);
        fault();
      });
      assert.equal(yield* Ref.get(state), failed);
    }),
  ));
