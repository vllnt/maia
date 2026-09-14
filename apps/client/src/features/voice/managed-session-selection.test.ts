import assert from "node:assert/strict";
import test from "node:test";

import { Deferred, Effect, Fiber, Layer } from "effect";

import {
  makeManagedSessionSelection,
  type ManagedSessionSelection,
  ManagedSessionService,
} from "./managed-session-selection.ts";

const session = { id: "session_1", revision: "1", state: "running" };

void test("list never selects; exact selection refreshes show; failed reads clear selection", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const states: ManagedSessionSelection[] = [];
      const shown: string[] = [];
      let fail = false;
      const controller = makeManagedSessionSelection((state) =>
        states.push(state),
      );
      const layer = Layer.succeed(ManagedSessionService, {
        list: () =>
          fail ? Effect.fail("offline") : Effect.succeed({ items: [session] }),
        show: (id) =>
          Effect.sync(() => {
            shown.push(id);
            return { session };
          }),
      });
      yield* controller.refresh().pipe(Effect.provide(layer));
      assert.equal(states.at(-1)?.selected, undefined);
      yield* controller.select(session.id).pipe(Effect.provide(layer));
      assert.equal(states.at(-1)?.selected?.id, session.id);
      yield* controller.refresh().pipe(Effect.provide(layer));
      assert.deepEqual(shown, [session.id, session.id]);
      fail = true;
      yield* controller.refresh().pipe(Effect.provide(layer));
      assert.deepEqual(states.at(-1), { items: [], status: "error" });
    }),
  ));

void test("disposed Workspace generation fences a late completion; replacement starts empty", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const pending = yield* Deferred.make<{
        items: readonly (typeof session)[];
      }>();
      const entered = yield* Deferred.make<boolean>();
      const states: ManagedSessionSelection[] = [];
      const controller = makeManagedSessionSelection((state) =>
        states.push(state),
      );
      const layer = Layer.succeed(ManagedSessionService, {
        list: () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(entered, true);
            return yield* Deferred.await(pending);
          }),
        show: () => Effect.succeed({ session }),
      });
      const fiber = yield* controller
        .refresh()
        .pipe(Effect.provide(layer), Effect.forkChild);
      yield* Deferred.await(entered);
      controller.dispose();
      yield* Deferred.succeed(pending, { items: [session] });
      yield* Fiber.join(fiber);
      assert.deepEqual(states, [{ items: [], status: "loading" }]);
      const replacement = makeManagedSessionSelection((state) =>
        states.push(state),
      );
      yield* replacement.refresh().pipe(
        Effect.provide(
          Layer.succeed(ManagedSessionService, {
            list: () => Effect.succeed({ items: [] }),
            show: () => Effect.succeed({ session }),
          }),
        ),
      );
      assert.deepEqual(states.at(-1), {
        items: [],
        selected: undefined,
        status: "ready",
      });
    }),
  ));
