import assert from "node:assert/strict";
import test from "node:test";

import {
  COORDINATOR_TOOL_OPERATIONS,
  type LocalNodeClient,
  MaiaClientError,
} from "@maiaos/sdk";
import type { DiscoveredNodeApiConnection } from "@maiaos/sdk/node";

import {
  type CliNodeOperations,
  makeCliNodeOperations,
} from "../local-node/client.js";

import { COORDINATOR_CALLS } from "./calls.js";

const nodeWith = (client: Partial<LocalNodeClient>) => {
  const discoveries: string[] = [];
  const node: CliNodeOperations = makeCliNodeOperations({
    connector: () => {
      discoveries.push("connect");
      return Promise.resolve({
        client,
        status: {},
      } as unknown as DiscoveredNodeApiConnection);
    },
    discoveryOptions: {},
  });
  return { discoveries, node };
};

const call = (operation: (typeof COORDINATOR_TOOL_OPERATIONS)[number]) => {
  const found = COORDINATOR_CALLS.get(operation);
  if (found === undefined) throw new Error(`No call for ${operation}.`);
  return found;
};

void test("every coordinator tool has exactly one SDK call", () => {
  assert.deepEqual(
    [...COORDINATOR_CALLS.keys()].toSorted(),
    [...COORDINATOR_TOOL_OPERATIONS].toSorted(),
  );
});

const withNullConnection: unknown = JSON.parse(
  '{"commandId":"command_a","connectionId":null,"expectedRevision":"0","workspaceId":"workspace_a"}',
);

void test("invalid tool arguments fail before Node discovery", async () => {
  const { discoveries, node } = nodeWith({});
  const results = await Promise.all([
    call("node.status")(node, { extra: true }),
    call("turn.wait")(node, { mode: "all", turnIds: [], waitMilliseconds: 1 }),
    call("turn.wait")(node, {
      mode: "all",
      turnIds: ["turn_a"],
      waitMilliseconds: 4001,
    }),
    call("session.create")(node, withNullConnection),
    call("session.list")(node, "project_a"),
  ]);
  results.forEach((result) => {
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, "invalid_argument");
  });
  assert.deepEqual(discoveries, []);
});

void test("valid tool arguments reach the matching SDK method", async () => {
  const seen: unknown[] = [];
  const { node } = nodeWith({
    status: () => Promise.resolve({ method: "node.status" } as never),
    waitTurns: (parameters) => {
      seen.push(parameters);
      return Promise.resolve({
        method: "turn.wait",
        satisfied: true,
        turns: [],
      });
    },
  });
  const wait = await call("turn.wait")(node, {
    mode: "any",
    turnIds: ["turn_a"],
    waitMilliseconds: 4000,
  });
  const status = await call("node.status")(node, {});
  assert.deepEqual(wait, {
    ok: true,
    value: { method: "turn.wait", satisfied: true, turns: [] },
  });
  assert.deepEqual(seen, [
    { mode: "any", turnIds: ["turn_a"], waitMilliseconds: 4000 },
  ]);
  assert.deepEqual(status, { ok: true, value: { method: "node.status" } });
});

void test("an unknown mutation outcome returns the command id to reconcile", async () => {
  const { node } = nodeWith({
    createSession: () =>
      Promise.reject(new MaiaClientError("outcome_unknown", "Lost.")),
  });
  const result = await call("session.create")(node, {
    commandId: "command_create_a",
    expectedRevision: "0",
    workspaceId: "workspace_a",
  });
  assert.deepEqual(result, {
    error: {
      code: "outcome_unknown",
      message: "Local request outcome unknown.",
      retryable: false,
    },
    ok: false,
    recovery: { commandId: "command_create_a" },
  });
});
