import assert from "node:assert/strict";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import {
  COORDINATOR_TOOL_OPERATIONS,
  coordinatorToolDefinitions,
  MaiaClientError,
  type MaiaTransport,
  workerToolDefinitions,
} from "@maiaos/sdk";
import { createLocalNodeEffectClient } from "@maiaos/sdk/node/effect";
import { Predicate } from "effect";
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
  exactReference,
  scriptedConnection,
  scriptedTransport,
} from "../testing/scripted-node.js";
import {
  sessionCredential,
  startSessionNode,
} from "../testing/session-node.js";

import { bindSdkOperation, COORDINATOR_CALLS, WORKER_CALLS } from "./calls.js";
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

/** What `actual` lacks of `expected`, and what it holds beyond it, by operation. */
const differences = (expected: readonly string[], actual: Iterable<string>) => {
  const found = new Set(actual);
  return {
    missing: expected.filter((operation) => !found.has(operation)),
    unexpected: [...found].filter((operation) => !expected.includes(operation)),
  };
};

void test("every MCP tool has exactly one SDK call, and every call has a tool", () => {
  assert.deepEqual(
    differences([...COORDINATOR_TOOL_OPERATIONS], COORDINATOR_CALLS.keys()),
    { missing: [], unexpected: [] },
  );
  assert.deepEqual(
    differences(
      workerToolDefinitions("orchestrator").map(({ operation }) => operation),
      WORKER_CALLS.keys(),
    ),
    { missing: [], unexpected: [] },
  );
});

type RecordedCall = {
  readonly args: readonly unknown[];
  readonly name: string;
};

/** A client whose every operation records its call and keeps the arity of the SDK operation it stands for. */
const recordingClient = (sdk: object, seen: RecordedCall[]): object =>
  Object.fromEntries(
    Object.entries(sdk).map(([name, operation]: [string, unknown]) => [
      name,
      Object.defineProperty(
        (...arguments_: readonly unknown[]) => {
          seen.push({ args: arguments_, name });
          return Effect.succeed(name);
        },
        "length",
        {
          value: Predicate.hasProperty(operation, "length")
            ? operation.length
            : 0,
        },
      ),
    ]),
  );

void test("every MCP tool runs the SDK operation its descriptor binds, with the arguments that operation takes", () => {
  const sdk = createLocalNodeEffectClient(answeringTransport(NODE_STATUS));
  const options = { messageId: "request_a" };
  const parameters = { sentinel: true };
  const tools = new Map(
    [
      ...coordinatorToolDefinitions(),
      ...workerToolDefinitions("orchestrator"),
    ].map((tool) => [tool.operation, tool]),
  );
  const mismatched = [...tools.values()]
    .filter((tool) => {
      const operation: unknown = Reflect.get(sdk, tool.sdkOperation);
      if (typeof operation !== "function") return true;
      const arguments_ = [
        [],
        [options],
        [parameters, options],
        [tool.operation, parameters, options],
      ][operation.length];
      const seen: RecordedCall[] = [];
      Effect.runSync(
        bindSdkOperation(tool)(recordingClient(sdk, seen), parameters, options),
      );
      return !isDeepStrictEqual(seen, [
        { args: arguments_, name: tool.sdkOperation },
      ]);
    })
    .map(({ operation }) => operation);
  assert.deepEqual(mismatched, []);
});

void test("a descriptor that binds an operation the SDK client lacks is a defect that names the tool", () => {
  assert.throws(
    () =>
      Effect.runSync(
        bindSdkOperation({
          operation: "agents.list",
          sdkOperation: "listEverything",
        })({}, {}, { messageId: "request_a" }),
      ),
    /listEverything for agents\.list/u,
  );
});

void test("every MCP tool refuses an argument its schema lacks before Node discovery", async () => {
  const { discoveries, node } = nodeWith(answeringTransport(NODE_STATUS));
  const results = await runWithCliServices(
    Effect.forEach(
      [...COORDINATOR_CALLS, ...WORKER_CALLS],
      ([operation, run]) =>
        run(node, { notAnArgument: true }).pipe(
          Effect.map((result) => [operation, result] as const),
        ),
    ),
  );
  assert.deepEqual(
    results
      .filter(
        ([, result]) => result.ok || result.error.code !== "invalid_argument",
      )
      .map(([operation]) => operation),
    [],
  );
  assert.deepEqual(discoveries, []);
});

void test("a tool that binds the typed call reaches its Node operation through it", async () => {
  const seen: unknown[] = [];
  const { node } = nodeWith(
    scriptedTransport((payload) => {
      seen.push(payload);
      return (
        exactReference(payload) ?? {
          error: { code: "not_found", message: "No.", retryable: false },
          ok: false,
        }
      );
    }),
  );
  const result = await runWithCliServices(
    call("reference.resolve")(node, {
      kind: "session",
      reference: "session_a",
    }),
  );
  assert.equal(result.ok, true);
  assert.deepEqual(seen, [
    {
      method: "reference.resolve",
      parameters: { kind: "session", reference: "session_a" },
    },
  ]);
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

void test("coordinator and worker status tools forward the requested health detail", async () => {
  const requests: unknown[] = [];
  const { node } = nodeWith(
    scriptedTransport((payload) => {
      requests.push(payload);
      return { ok: true, result: NODE_STATUS };
    }),
  );
  const worker = WORKER_CALLS.get("node.status");
  assert.ok(worker);
  const omitted: unknown = undefined;
  const results = await runWithCliServices(
    Effect.all([
      call("node.status")(node, omitted),
      call("node.status")(node, { hostHealth: true }),
      worker(node, { hostHealth: "pressure" }),
    ]),
  );
  assert.ok(results.every(({ ok }) => ok));
  assert.deepEqual(requests, [
    { method: "node.status", parameters: {} },
    { method: "node.status", parameters: { hostHealth: true } },
    { method: "node.status", parameters: { hostHealth: "pressure" } },
  ]);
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
    [...COORDINATOR_CALLS.keys()].filter((name) =>
      /rollback|^node\.update\.apply/u.test(name),
    ),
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

void test("the secret request tool takes a name and a command ID and no value field", async () => {
  const request = WORKER_CALLS.get("secret.request");
  if (request === undefined) throw new Error("No call for secret requests.");
  const invalid = nodeWith(answeringTransport(NODE_STATUS));
  const refused = await runWithCliServices(
    Effect.all([
      request(invalid.node, { commandId: "command_a", name: "1token" }),
      request(invalid.node, { commandId: "command_a", name: "has space" }),
      request(invalid.node, {
        commandId: "command_a",
        name: "deploy_key",
        secretValue: "not-a-real-secret-0000",
      }),
      request(invalid.node, { name: "deploy_key" }),
    ]),
  );
  refused.forEach((result) => {
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, "invalid_argument");
  });
  assert.deepEqual(invalid.discoveries, []);
  const seen: unknown[] = [];
  const { node } = nodeWith(
    scriptedTransport((payload) => {
      if (
        typeof payload !== "object" ||
        payload === null ||
        Reflect.get(payload, "method") !== "secret.request"
      )
        return { ok: true, result: NODE_STATUS };
      seen.push(Reflect.get(payload, "parameters"));
      return {
        error: {
          code: "resource_not_found",
          message: "Unscripted.",
          retryable: false,
        },
        ok: false,
      };
    }),
  );
  await runWithCliServices(
    request(node, { commandId: "command_a", name: "deploy_key" }),
  );
  assert.deepEqual(seen, [{ commandId: "command_a", name: "deploy_key" }]);
});

void test("every worker tool is an orchestrator tool", () => {
  const orchestrator = new Set(
    workerToolDefinitions("orchestrator").map(({ operation }) => operation),
  );
  workerToolDefinitions().forEach(({ operation }) => {
    assert.ok(orchestrator.has(operation));
  });
});

void test("a coordinator lists and sends a Session's native commands: a mutating one returns its preview, an undeclared one fails naming it, and no tool confirms", async () => {
  const seen: unknown[] = [];
  const refusal = {
    code: "session_command_refused",
    message:
      "The claude-code executor declares no /deploy command at harness version 2.1.302.",
    retryable: false,
  };
  const { node } = nodeWith(
    scriptedTransport((payload) => {
      seen.push(payload);
      const parameters: unknown = Predicate.hasProperty(payload, "parameters")
        ? payload.parameters
        : undefined;
      if (
        Predicate.hasProperty(payload, "method") &&
        payload.method === "session.command.list"
      )
        return {
          ok: true,
          result: {
            commands: [{ class: "mutating", name: "compact" }],
            executor: "claude-code",
            harnessVersion: "2.1.302",
            method: "session.command.list",
            sessionId: "session_a",
            transport: "agent-sdk",
          },
        };
      return Predicate.hasProperty(parameters, "command") &&
        parameters.command === "compact"
        ? {
            ok: true,
            result: {
              class: "mutating",
              command: "compact",
              commandId: "command_compact",
              expectedRevision: "4",
              inputDigest: "a".repeat(64),
              method: "session.command.send",
              outcome: "preview",
              proof: "B".repeat(43),
              sessionId: "session_a",
              validUntil: "2026-11-25T10:00:30.000Z",
            },
          }
        : { error: refusal, ok: false };
    }),
  );
  const send = (command: string) =>
    runWithCliServices(
      call("session.command.send")(node, {
        command,
        commandId: `command_${command}`,
        expectedRevision: "4",
        sessionId: "session_a",
      }),
    );

  const listed = await runWithCliServices(
    call("session.command.list")(node, { sessionId: "session_a" }),
  );
  const previewed = await send("compact");
  const refused = await send("deploy");

  const value = (result: typeof listed) =>
    result.ok && Predicate.isObject(result.value) ? result.value : {};
  assert.deepEqual(
    [value(listed), value(previewed)].map((result) => [
      Reflect.get(result, "method"),
      Reflect.get(result, "outcome"),
      "receipt" in result,
    ]),
    [
      ["session.command.list", undefined, false],
      ["session.command.send", "preview", false],
    ],
  );
  assert.deepEqual(refused, { error: refusal, ok: false });
  assert.equal(toolResult(refused).isError, true);
  assert.deepEqual(
    seen.map((payload) =>
      Predicate.hasProperty(payload, "method") ? payload.method : undefined,
    ),
    ["session.command.list", "session.command.send", "session.command.send"],
  );
  assert.deepEqual(
    [...COORDINATOR_CALLS.keys()].filter((operation) =>
      operation.startsWith("session.command."),
    ),
    ["session.command.list", "session.command.send"],
  );
});
