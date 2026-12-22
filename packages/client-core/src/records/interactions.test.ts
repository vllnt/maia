import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import {
  type InteractionsState,
  makeInteractionsView,
} from "./interactions.js";
import {
  available,
  collector,
  interactionId,
  makeInteraction,
  makeRecordsNode,
  PROJECT,
  run,
} from "./testing/records-node.js";

void test("an Interaction read for the asking principal never keeps the answer", () => {
  const node = makeRecordsNode();
  node.details.set(interactionId(1), makeInteraction(1));
  return run(
    node,
    Effect.gen(function* () {
      const states = yield* collector<InteractionsState>();
      const view = yield* makeInteractionsView(
        { projectId: PROJECT, sessionId: "session_01" },
        states.emit,
      );
      yield* view.load;
      yield* states.next((state) => state.capability === "available");
      node.details.set(interactionId(1), makeInteraction(1, "answered"));
      assert.equal(yield* view.reread([interactionId(1)]), true);
      const [held] = available(yield* view.read).records;
      assert.equal(held?.lifecycleStatus, "answered");
      assert.equal(held?.revision, "2");
      assert.deepEqual(
        Object.keys(held ?? {}).filter((key) =>
          ["answer", "respondingActorId", "responseDigest"].includes(key),
        ),
        [],
      );
    }),
  );
});

void test("an Interaction that expires by the clock replaces its pending row at the same revision", () => {
  const node = makeRecordsNode();
  node.details.set(interactionId(1), makeInteraction(1));
  return run(
    node,
    Effect.gen(function* () {
      const states = yield* collector<InteractionsState>();
      const view = yield* makeInteractionsView(
        { projectId: PROJECT, sessionId: "session_01" },
        states.emit,
      );
      yield* view.load;
      yield* states.next((state) => state.capability === "available");
      node.details.set(interactionId(1), makeInteraction(1, "expired"));
      assert.equal(yield* view.reread([interactionId(1)]), true);
      const [held] = available(yield* view.read).records;
      assert.equal(held?.lifecycleStatus, "expired");
      assert.equal(held?.revision, "1");
    }),
  );
});
