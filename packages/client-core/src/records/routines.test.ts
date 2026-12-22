import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { makeRoutinesView, type RoutinesState } from "./routines.js";
import {
  available,
  collector,
  makeFire,
  makeRecordsNode,
  makeRoutine,
  PROJECT,
  routineId,
  run,
} from "./testing/records-node.js";

void test("a Routine's show carries its fire history, and a later list keeps it", () => {
  const node = makeRecordsNode();
  node.routines.set(routineId(1), makeRoutine(1));
  node.fires.set(routineId(1), [makeFire(1, 1)]);
  return run(
    node,
    Effect.gen(function* () {
      const states = yield* collector<RoutinesState>();
      const view = yield* makeRoutinesView({ projectId: PROJECT }, states.emit);
      yield* view.load;
      yield* states.next(
        (state) => state.capability === "available" && !state.refreshing,
      );
      assert.equal(available(yield* view.read).records[0]?.fires, undefined);
      assert.equal(yield* view.reread([routineId(1)]), true);
      assert.equal(available(yield* view.read).records[0]?.fires?.length, 1);
      const before = (yield* view.read).generation;
      yield* view.refresh;
      yield* states.next(
        (state) =>
          state.generation > before &&
          state.capability === "available" &&
          !state.refreshing,
      );
      assert.equal(available(yield* view.read).records[0]?.fires?.length, 1);
      assert.equal(
        node.calls.filter(({ method }) => method === "routine.list").length,
        2,
      );
    }),
  );
});
