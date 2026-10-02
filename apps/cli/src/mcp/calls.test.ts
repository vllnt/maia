import assert from "node:assert/strict";
import test from "node:test";

import {
  COORDINATOR_TOOL_OPERATIONS,
  MaiaClientError,
  type MaiaTransport,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  type CliNodeOperations,
  makeCliNodeOperations,
} from "../local-node/index.js";
import { runWithCliServices } from "../testing/cli.js";
import { NODE_STATUS } from "../testing/node-status.js";
import {
  answeringTransport,
  scriptedConnection,
  scriptedTransport,
} from "../testing/scripted-node.js";

import { COORDINATOR_CALLS } from "./calls.js";

/** Coordinator calls over the real SDK client and `transport`, counting discoveries. */
const nodeWith = (transport: MaiaTransport) => {
  const discoveries: string[] = [];
  const connection = scriptedConnection(transport);
  const node: CliNodeOperations = makeCliNodeOperations({
    connector: () =>
      Effect.sync(() => {
        discoveries.push("connect");
        return connection;
      }),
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
  const { discoveries, node } = nodeWith(answeringTransport(NODE_STATUS));
  const results = await runWithCliServices(
    Effect.all([
      call("node.status")(node, { extra: true }),
      call("turn.wait")(node, {
        mode: "all",
        turnIds: [],
        waitMilliseconds: 1,
      }),
      call("turn.wait")(node, {
        mode: "all",
        turnIds: ["turn_a"],
        waitMilliseconds: 4001,
      }),
      call("session.create")(node, withNullConnection),
      call("session.list")(node, "project_a"),
    ]),
  );
  results.forEach((result) => {
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, "invalid_argument");
  });
  assert.deepEqual(discoveries, []);
});

void test("valid tool arguments reach the matching SDK method", async () => {
  const seen: unknown[] = [];
  const { node } = nodeWith(
    scriptedTransport((payload) => {
      const request = payload as {
        readonly method: string;
        readonly parameters?: unknown;
      };
      if (request.method !== "turn.wait")
        return { ok: true, result: NODE_STATUS };
      seen.push(request.parameters);
      return {
        ok: true,
        result: { method: "turn.wait", satisfied: true, turns: [] },
      };
    }),
  );
  const [wait, status] = await runWithCliServices(
    Effect.all([
      call("turn.wait")(node, {
        mode: "any",
        turnIds: ["turn_a"],
        waitMilliseconds: 4000,
      }),
      call("node.status")(node, {}),
    ]),
  );
  assert.deepEqual(wait, {
    ok: true,
    value: { method: "turn.wait", satisfied: true, turns: [] },
  });
  assert.deepEqual(seen, [
    { mode: "any", turnIds: ["turn_a"], waitMilliseconds: 4000 },
  ]);
  assert.deepEqual(status, { ok: true, value: NODE_STATUS });
});

void test("an unknown mutation outcome returns the command id to reconcile", async () => {
  const { node } = nodeWith({
    request: () =>
      Promise.reject(new MaiaClientError("outcome_unknown", "Lost.")),
  });
  const result = await runWithCliServices(
    call("session.create")(node, {
      commandId: "command_create_a",
      expectedRevision: "0",
      workspaceId: "workspace_a",
    }),
  );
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
