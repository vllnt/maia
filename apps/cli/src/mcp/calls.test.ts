import assert from "node:assert/strict";
import test from "node:test";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import {
  COORDINATOR_TOOL_OPERATIONS,
  MaiaClientError,
  type MaiaTransport,
  workerToolDefinitions,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  type CliNodeOperations,
  makeCliNodeOperations,
} from "../local-node/index.js";
import { runWithCliServices, testEnvironment } from "../testing/cli.js";
import { NODE_STATUS } from "../testing/node-status.js";
import {
  answeringTransport,
  scriptedConnection,
  scriptedTransport,
} from "../testing/scripted-node.js";
import {
  sessionCredential,
  startSessionNode,
} from "../testing/session-node.js";

import { COORDINATOR_CALLS, WORKER_CALLS } from "./calls.js";
import { toolResult } from "./server.js";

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

void test("the update tools show, pause and resume; a rollback has no tool", async () => {
  const seen: unknown[] = [];
  const results = [
    {
      method: "node.update.pause",
      paused: true,
      reason: "release freeze",
      receiptId: "receipt_a",
      replayed: false,
      revision: "2",
    },
    {
      method: "node.update.resume",
      paused: false,
      receiptId: "receipt_b",
      replayed: false,
      revision: "3",
    },
    { method: "node.update.show", nodes: [], paused: false, revision: "3" },
  ];
  const { node } = nodeWith(
    scriptedTransport((payload) => {
      const request = payload as {
        readonly method: string;
        readonly parameters?: unknown;
      };
      seen.push(request);
      return {
        ok: true,
        result: results.find(({ method }) => method === request.method),
      };
    }),
  );
  const outcomes = await runWithCliServices(
    Effect.all([
      call("node.update.show")(node, {}),
      call("node.update.pause")(node, {
        commandId: "command_pause_a",
        reason: "release freeze",
      }),
      call("node.update.resume")(node, { commandId: "command_resume_a" }),
      call("node.update.pause")(node, { reason: "no command id" }),
      call("node.update.show")(node, { extra: true }),
    ]),
  );
  assert.deepEqual(
    outcomes.map((outcome) => outcome.ok),
    [true, true, true, false, false],
  );
  assert.deepEqual(seen, [
    { method: "node.update.show", parameters: {} },
    {
      method: "node.update.pause",
      parameters: { commandId: "command_pause_a", reason: "release freeze" },
    },
    {
      method: "node.update.resume",
      parameters: { commandId: "command_resume_a" },
    },
  ]);
  assert.deepEqual(
    [...COORDINATOR_CALLS.keys()].filter((name) => name.includes("rollback")),
    [],
  );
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

void test("a worker's maia mcp acts as its Session: a call outside its role is a role_denied tool error", async () => {
  const roleDenied = {
    code: "role_denied",
    message:
      "The worker role of this Session credential does not allow session.show.",
    retryable: false,
  };
  const node = await startSessionNode(() => ({ error: roleDenied, ok: false }));
  const credential = sessionCredential();
  try {
    const result = await Effect.runPromise(
      call("session.show")(makeCliNodeOperations(), {
        sessionId: "session_a",
      }).pipe(
        Effect.provide(
          Layer.merge(
            NodeCrypto.layer,
            testEnvironment([
              ["MAIA_SESSION_CREDENTIAL", credential],
              ["MAIA_NODE_ORIGIN", node.origin],
            ]),
          ),
        ),
      ),
    );
    assert.equal(toolResult(result).isError, true);
    assert.deepEqual(result, { error: roleDenied, ok: false });
    assert.deepEqual(node.requests, [
      { authorization: `Maia-Session ${credential}`, method: "node.status" },
      { authorization: `Maia-Session ${credential}`, method: "session.show" },
    ]);
  } finally {
    await node.close();
  }
});

void test("the Project knowledge search tool checks its arguments before the Node, then sends the query and limit alone", async () => {
  const search = WORKER_CALLS.get("project.knowledge.search");
  if (search === undefined) throw new Error("No call for project knowledge.");
  const invalid = nodeWith(answeringTransport(NODE_STATUS));
  const refused = await runWithCliServices(
    Effect.all([
      search(invalid.node, { query: "x".repeat(257) }),
      search(invalid.node, { limit: 21, query: "alpha" }),
      search(invalid.node, { extra: true, query: "alpha" }),
      search(invalid.node, {}),
    ]),
  );
  refused.forEach((result) => {
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, "invalid_argument");
  });
  assert.deepEqual(invalid.discoveries, []);
  const seen: unknown[] = [];
  const hits = [{ path: "docs/a.md", snippet: "alpha" }];
  const { node } = nodeWith(
    scriptedTransport((payload) => {
      if (
        typeof payload !== "object" ||
        payload === null ||
        Reflect.get(payload, "method") !== "project.knowledge.search"
      )
        return { ok: true, result: NODE_STATUS };
      seen.push(Reflect.get(payload, "parameters"));
      return {
        ok: true,
        result: {
          hits,
          method: "project.knowledge.search",
          projectId: "project_a",
          revision: "3",
        },
      };
    }),
  );
  const found = await runWithCliServices(
    search(node, { limit: 5, query: "alpha" }),
  );
  assert.equal(found.ok, true);
  assert.deepEqual(seen, [{ limit: 5, query: "alpha" }]);
});

void test("every worker and orchestrator tool has exactly one SDK call and no coordinator extras", () => {
  assert.deepEqual(
    [...WORKER_CALLS.keys()].toSorted(),
    workerToolDefinitions("orchestrator")
      .map(({ operation }) => operation)
      .toSorted(),
  );
  const orchestrator = new Set(
    workerToolDefinitions("orchestrator").map(({ operation }) => operation),
  );
  workerToolDefinitions().forEach(({ operation }) => {
    assert.ok(orchestrator.has(operation));
  });
});
