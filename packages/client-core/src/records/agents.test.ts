import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import {
  agentId,
  available,
  loadedAgents,
  makeAgent,
  makeRecordsNode,
  PROJECT,
  run,
  seedAgents,
} from "./testing/records-node.js";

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
