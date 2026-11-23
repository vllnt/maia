import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError } from "@maiaos/sdk";
import { Deferred, Effect, Fiber } from "effect";

import { type AgentsState, makeAgentsView } from "./agents.js";
import {
  type InteractionsState,
  makeInteractionsView,
} from "./interactions.js";
import { makeRoutinesView, type RoutinesState } from "./routines.js";
import type { RecordsClient } from "./service.js";
import {
  advance,
  agentId,
  available,
  collector,
  interactionId,
  loadedAgents,
  makeAgent,
  makeFire,
  makeInteraction,
  makeRecordsNode,
  makeRoutine,
  PROJECT,
  type RecordsNode,
  routineId,
  run,
  seedAgents,
} from "./testing/records-node.js";

const revisionsOf = (state: AgentsState) =>
  available(state).records.map(({ revision }) => revision);

void test("loads the bounded snapshot of one Project's Agents", () => {
  const node = makeRecordsNode();
  seedAgents(node, 3);
  node.agents.set(agentId(9), makeAgent(9, "1", "project_other"));
  return run(
    node,
    Effect.gen(function* () {
      const { view } = yield* loadedAgents;
      const state = available(yield* view.read);
      assert.deepEqual(
        state.records.map(({ id }) => id),
        [agentId(1), agentId(2), agentId(3)],
      );
      assert.equal(state.truncated, false);
      assert.equal(state.reloaded, undefined);
      assert.deepEqual(
        node.calls.map(({ method, parameters }) => ({ method, parameters })),
        [
          {
            method: "agents.list",
            parameters: { limit: 100, projectId: PROJECT },
          },
        ],
      );
    }),
  );
});

void test("holds 500 Agents and says the Node has more", () => {
  const node = makeRecordsNode();
  seedAgents(node, 520);
  return run(
    node,
    Effect.gen(function* () {
      const { view } = yield* loadedAgents;
      const state = available(yield* view.read);
      assert.equal(state.records.length, 500);
      assert.equal(state.truncated, true);
      assert.equal(node.calls.length, 5);
      assert.deepEqual(node.calls.at(-1)?.parameters, {
        afterCursor: "400",
        limit: 100,
        projectId: PROJECT,
      });
    }),
  );
});

void test("500 Agents fit the cap exactly and are not truncated", () => {
  const node = makeRecordsNode();
  seedAgents(node, 500);
  return run(
    node,
    Effect.gen(function* () {
      const { view } = yield* loadedAgents;
      const state = available(yield* view.read);
      assert.equal(state.records.length, 500);
      assert.equal(state.truncated, false);
    }),
  );
});

/** Loads a view of two Agents and returns the first state that is not loading. */
const failedState = (node: RecordsNode) => {
  seedAgents(node, 2);
  return Effect.gen(function* () {
    const states = yield* collector<AgentsState>();
    const view = yield* makeAgentsView({ projectId: PROJECT }, states.emit);
    yield* view.load;
    return yield* states.next((state) => state.capability !== "loading");
  });
};

void test("a Node without the list is unavailable and shows no records", () => {
  const node = makeRecordsNode();
  node.refuse.set("agents.list", "unsupported_method");
  return run(
    node,
    Effect.gen(function* () {
      const state = yield* failedState(node);
      assert.deepEqual(state, {
        capability: "unavailable",
        generation: 1,
        reason: "unavailable",
      });
    }),
  );
});

void test("a Node that refuses the list is denied and shows no records", () => {
  const node = makeRecordsNode();
  node.refuse.set("agents.list", "authorization_failed");
  return run(
    node,
    Effect.gen(function* () {
      const state = yield* failedState(node);
      assert.deepEqual(state, {
        capability: "denied",
        generation: 1,
        reason: "denied",
      });
    }),
  );
});

void test("a transport that refuses the request is denied", () => {
  const node = makeRecordsNode();
  const client: RecordsClient = {
    ...node.client,
    listAgents: () =>
      Promise.reject(
        new MaiaClientError("cancelled", "Stopped.", {
          cause: { reason: "request_denied" },
        }),
      ),
  };
  return run(
    node,
    Effect.gen(function* () {
      const state = yield* failedState(node);
      assert.equal(state.capability, "denied");
      assert.equal("records" in state, false);
    }),
    client,
  );
});

void test("a Node that does not answer is offline and shows no records", () => {
  const node = makeRecordsNode();
  const client: RecordsClient = {
    ...node.client,
    listAgents: () =>
      Promise.reject(new MaiaClientError("transport_failure", "Lost.")),
  };
  return run(
    node,
    Effect.gen(function* () {
      const state = yield* failedState(node);
      assert.deepEqual(state, {
        capability: "offline",
        generation: 1,
        reason: "offline",
      });
    }),
    client,
  );
});

void test("a view that loses its permission drops the records it held", () => {
  const node = makeRecordsNode();
  seedAgents(node, 2);
  return run(
    node,
    Effect.gen(function* () {
      const { states, view } = yield* loadedAgents;
      assert.equal(available(yield* view.read).records.length, 2);
      node.refuse.set("agents.list", "authorization_failed");
      yield* view.refresh;
      const state = yield* states.next(
        ({ capability }) => capability === "denied",
      );
      assert.equal("records" in state, false);
      assert.equal("records" in (yield* view.read), false);
    }),
  );
});

void test("a reread applies a newer revision and adds a new record last", () => {
  const node = makeRecordsNode();
  seedAgents(node, 2);
  return run(
    node,
    Effect.gen(function* () {
      const { view } = yield* loadedAgents;
      node.agents.set(agentId(1), makeAgent(1, "2"));
      node.agents.set(agentId(4), makeAgent(4));
      assert.equal(yield* view.reread([agentId(1), agentId(4)]), true);
      const state = available(yield* view.read);
      assert.deepEqual(
        state.records.map(({ id }) => id),
        [agentId(1), agentId(2), agentId(4)],
      );
      assert.deepEqual(revisionsOf(state), ["2", "1", "1"]);
      assert.deepEqual(
        node.calls.map(({ method }) => method),
        ["agents.list", "agents.show", "agents.show"],
      );
    }),
  );
});

void test("a read of an older revision does not replace the newer one", () => {
  const node = makeRecordsNode();
  node.agents.set(agentId(1), makeAgent(1, "3"));
  return run(
    node,
    Effect.gen(function* () {
      const { view } = yield* loadedAgents;
      node.agents.set(agentId(1), makeAgent(1, "2"));
      assert.equal(yield* view.reread([agentId(1)]), true);
      assert.deepEqual(revisionsOf(yield* view.read), ["3"]);
      assert.equal(node.calls.at(-1)?.method, "agents.show");
    }),
  );
});

void test("an older answer that arrives last never replaces the newer one", () => {
  const node = makeRecordsNode();
  node.agents.set(agentId(1), makeAgent(1, "1"));
  return run(
    node,
    Effect.gen(function* () {
      const { view } = yield* loadedAgents;
      const arrived = yield* Deferred.make<boolean>();
      const release = yield* Deferred.make<boolean>();
      const gate = { armed: true };
      node.hold.current = ({ method }) =>
        Effect.suspend(() => {
          if (method !== "agents.show" || !gate.armed) return Effect.void;
          gate.armed = false;
          return Deferred.succeed(arrived, true).pipe(
            Effect.andThen(Deferred.await(release)),
          );
        });
      node.agents.set(agentId(1), makeAgent(1, "2"));
      const older = yield* Effect.forkChild(view.reread([agentId(1)]));
      yield* Deferred.await(arrived);
      node.agents.set(agentId(1), makeAgent(1, "3"));
      assert.equal(yield* view.reread([agentId(1)]), true);
      assert.deepEqual(revisionsOf(yield* view.read), ["3"]);
      yield* Deferred.succeed(release, true);
      assert.equal(yield* Fiber.join(older), true);
      assert.deepEqual(revisionsOf(yield* view.read), ["3"]);
    }),
  );
});

void test("a list read that a newer read replaced never brings back a record the Node dropped", () => {
  const node = makeRecordsNode();
  seedAgents(node, 2);
  return run(
    node,
    Effect.gen(function* () {
      const states = yield* collector<AgentsState>();
      const view = yield* makeAgentsView({ projectId: PROJECT }, states.emit);
      const arrived = yield* Deferred.make<boolean>();
      const release = yield* Deferred.make<boolean>();
      const gate = { armed: true };
      node.hold.current = ({ method }) =>
        Effect.suspend(() => {
          if (method !== "agents.list" || !gate.armed) return Effect.void;
          gate.armed = false;
          return Deferred.succeed(arrived, true).pipe(
            Effect.andThen(Deferred.await(release)),
          );
        });
      yield* view.load;
      yield* Deferred.await(arrived);
      node.agents.delete(agentId(2));
      yield* view.load;
      yield* states.next(
        (state) =>
          state.capability === "available" &&
          !state.refreshing &&
          state.records.length === 1,
      );
      yield* Deferred.succeed(release, true);
      yield* advance(500);
      const state = available(yield* view.read);
      assert.equal(state.generation, 2);
      assert.deepEqual(
        state.records.map(({ id }) => id),
        [agentId(1)],
      );
    }),
  );
});

void test("a record the Node no longer holds leaves the view", () => {
  const node = makeRecordsNode();
  seedAgents(node, 3);
  return run(
    node,
    Effect.gen(function* () {
      const { view } = yield* loadedAgents;
      node.agents.delete(agentId(2));
      assert.equal(yield* view.reread([agentId(2)]), true);
      assert.deepEqual(
        available(yield* view.read).records.map(({ id }) => id),
        [agentId(1), agentId(3)],
      );
    }),
  );
});

void test("a read that fails reports it and keeps the records held", () => {
  const node = makeRecordsNode();
  seedAgents(node, 2);
  return run(
    node,
    Effect.gen(function* () {
      const { view } = yield* loadedAgents;
      node.refuse.set("agents.show", "authorization_failed");
      assert.equal(yield* view.reread([agentId(1)]), false);
      assert.equal(available(yield* view.read).records.length, 2);
    }),
  );
});

void test("a record outside the view's Project is not held", () => {
  const node = makeRecordsNode();
  seedAgents(node, 1);
  node.agents.set(agentId(8), makeAgent(8, "1", "project_other"));
  return run(
    node,
    Effect.gen(function* () {
      const { view } = yield* loadedAgents;
      assert.equal(yield* view.reread([agentId(8)]), true);
      assert.deepEqual(
        available(yield* view.read).records.map(({ id }) => id),
        [agentId(1)],
      );
    }),
  );
});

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

/** Runs a reload of the view to its end under the test clock. */
const reloadOf = (
  view: { readonly reload: (reason?: "resync") => Effect.Effect<void> },
  reason?: "resync",
) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(view.reload(reason));
    yield* advance(500);
    yield* Fiber.join(fiber);
  });

void test("a reload with no reason reads the list again and sets no notice", () => {
  const node = makeRecordsNode();
  seedAgents(node, 1);
  return run(
    node,
    Effect.gen(function* () {
      const { view } = yield* loadedAgents;
      node.agents.set(agentId(2), makeAgent(2));
      yield* reloadOf(view);
      const state = available(yield* view.read);
      assert.equal(state.records.length, 2);
      assert.equal(state.reloaded, undefined);
      assert.equal(state.reloadReason, undefined);
    }),
  );
});

void test("a reload with a reason says why, until the next reload", () => {
  const node = makeRecordsNode();
  seedAgents(node, 1);
  return run(
    node,
    Effect.gen(function* () {
      const { view } = yield* loadedAgents;
      yield* reloadOf(view, "resync");
      const state = available(yield* view.read);
      assert.equal(state.reloaded, true);
      assert.equal(state.reloadReason, "resync");
      yield* reloadOf(view);
      assert.equal(available(yield* view.read).reloaded, undefined);
    }),
  );
});

void test("a reload notice survives the reread of one record and ends with the next list read", () => {
  const node = makeRecordsNode();
  seedAgents(node, 1);
  return run(
    node,
    Effect.gen(function* () {
      const { view } = yield* loadedAgents;
      yield* reloadOf(view, "resync");
      assert.equal(yield* view.reread([agentId(1)]), true);
      const state = available(yield* view.read);
      assert.equal(state.reloaded, true);
      assert.equal(state.reloadReason, "resync");
      yield* reloadOf(view);
      assert.equal(available(yield* view.read).reloaded, undefined);
    }),
  );
});

void test("a reload of a view whose list read failed emits no loading state", () => {
  const node = makeRecordsNode();
  seedAgents(node, 1);
  node.refuse.set("agents.list", "unsupported_method");
  return run(
    node,
    Effect.gen(function* () {
      const seen: AgentsState[] = [];
      const view = yield* makeAgentsView({ projectId: PROJECT }, (state) => {
        seen.push(state);
      });
      yield* view.load;
      yield* advance(500);
      assert.equal(seen.at(-1)?.capability, "unavailable");
      const before = seen.length;
      yield* reloadOf(view);
      yield* reloadOf(view);
      assert.equal(seen.length > before, true);
      assert.deepEqual(
        seen.slice(before).map(({ capability }) => capability),
        ["unavailable", "unavailable"],
      );
      node.refuse.delete("agents.list");
      yield* reloadOf(view);
      assert.equal(available(yield* view.read).records.length, 1);
    }),
  );
});

void test("a reload recovers a view whose list read failed", () => {
  const node = makeRecordsNode();
  seedAgents(node, 1);
  node.refuse.set("agents.list", "storage_failure");
  return run(
    node,
    Effect.gen(function* () {
      const states = yield* collector<AgentsState>();
      const view = yield* makeAgentsView({ projectId: PROJECT }, states.emit);
      yield* view.load;
      yield* states.next(({ capability }) => capability === "offline");
      node.refuse.delete("agents.list");
      yield* reloadOf(view);
      assert.equal(available(yield* view.read).records.length, 1);
    }),
  );
});
