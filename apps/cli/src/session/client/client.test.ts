import assert from "node:assert/strict";
import test from "node:test";

import type {
  SessionCreationPlan,
  SessionWaitParameters,
  SessionWaitResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { makeCliNodeOperations } from "../../local-node/index.js";
import { runWithCliServices, testEnvironment } from "../../testing/cli.js";
import {
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedTransport,
} from "../../testing/scripted-node.js";
import { makeSessionClient } from "../index.js";
import { reached, waiting } from "../testing/wait.js";

const { createSession } = makeSessionClient(makeCliNodeOperations());

void test("rejects invalid session creation before local-node discovery", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const result = yield* createSession({
        workspaceId: "invalid workspace",
      });

      assert.equal(result.ok, false);
      assert.equal(result.error.code, "invalid_argument");
    }).pipe(Effect.provide(testEnvironment([["MAIA_TEST_MODE", "1"]]))),
  ));

const scriptedNode = (results: readonly SessionWaitResult[]) => {
  const requests: SessionWaitParameters[] = [];
  const remaining = [...results];
  const transport = scriptedTransport((payload) => {
    const request = payload as { readonly parameters: SessionWaitParameters };
    requests.push(request.parameters);
    return { ok: true, result: remaining.shift() ?? waiting };
  });
  const node = makeCliNodeOperations({
    connector: scriptedConnector(scriptedConnection(transport)),
    discoveryOptions: {},
  });
  return { node, requests };
};

const input = (timeoutMilliseconds: number, state = "idle") => ({
  sessionId: "session_a",
  states: [state],
  timeoutMilliseconds,
});

void test("session wait repeats bounded Node waits until the Session reaches the state", async () => {
  const { node, requests } = scriptedNode([waiting, waiting, reached]);
  const result = await runWithCliServices(
    makeSessionClient(node).waitSession(input(60_000)),
  );
  assert.deepEqual(result, { ok: true, value: reached });
  assert.deepEqual(
    requests.map((request) => request.waitMilliseconds),
    [4000, 4000, 4000],
  );
});

void test("session wait never asks past its budget", async () => {
  const { node, requests } = scriptedNode([]);
  const result = await runWithCliServices(
    makeSessionClient(node).waitSession(input(50)),
  );
  assert.deepEqual(result, { ok: true, value: waiting });
  assert.ok(
    requests.every((request) => request.waitMilliseconds <= 50),
    "no request asks for more than the whole budget",
  );
});

void test("session wait refuses an unknown state before any request", async () => {
  const { node, requests } = scriptedNode([]);
  const result = await runWithCliServices(
    makeSessionClient(node).waitSession(input(9000, "sleeping")),
  );
  assert.equal(result.ok, false);
  assert.deepEqual(requests, []);
});

const at = "2026-11-01T00:00:00.000Z";
const created = {
  createdAt: at,
  id: "session_new",
  projectId: "project_01",
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: at,
  workspaceId: "workspace_01",
  workspaceRevision: "2",
} as const;
const createReceipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_1",
  createdAt: at,
  eventCursor: "8",
  method: "session.create",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: created.id, type: "session" },
  updatedAt: at,
} as const;
const plan: SessionCreationPlan = {
  items: [
    {
      commands: { create: "command_1", send: "command_2", start: "command_3" },
      index: 0,
      line: 1,
      task: "Review the build.",
    },
  ],
  refusals: [],
  session: {},
  workspaceId: "workspace_01",
};

/** A Node that creates the Session and refuses every other request. */
const createsOnly = (payload: unknown): ScriptedAnswer =>
  (payload as { readonly method: string }).method === "session.create"
    ? {
        ok: true,
        result: {
          delivery: "new",
          method: "session.create",
          receipt: createReceipt,
          session: created,
        },
      }
    : {
        error: {
          code: "resource_not_found",
          message: "Nothing to start.",
          retryable: false,
        },
        ok: false,
      };

void test("session creation with until created stops at the Session: the Node sees no start and no turn", async () => {
  const requests: unknown[] = [];
  const node = makeCliNodeOperations({
    connector: scriptedConnector(
      scriptedConnection(scriptedTransport(createsOnly, requests)),
    ),
    discoveryOptions: {},
  });
  const result = await runWithCliServices(
    makeSessionClient(node).runSessions(plan, { until: "created" }),
  );
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.ok && result.value.map(({ sessionId, stage }) => [stage, sessionId]),
    [["created", created.id]],
  );
  assert.deepEqual(
    requests.map((request) => (request as { readonly method: string }).method),
    ["session.create"],
  );
});

void test("a create the protocol refuses reaches no Node and carries the rule it broke", async () => {
  const requests: unknown[] = [];
  const node = makeCliNodeOperations({
    connector: scriptedConnector(
      scriptedConnection(scriptedTransport(createsOnly, requests)),
    ),
    discoveryOptions: {},
  });
  const result = await runWithCliServices(
    makeSessionClient(node).runSessions({
      ...plan,
      session: {
        cwd: "/work/repo",
        executor: "claude-code",
        hostAuthority: true,
        role: "orchestrator",
      },
    }),
  );
  assert.deepEqual(requests, []);
  const [outcome] = result.ok ? result.value : [];
  assert.equal(outcome?.stage, "refused");
  assert.equal(outcome?.error?.code, "invalid_request");
  assert.match(
    outcome?.error?.message ?? "",
    /^The Maia request failed runtime validation: Expected host authority .* in the worker role or as an orchestrator with an owner label; .* at \["parameters"\]\.$/u,
  );
});
