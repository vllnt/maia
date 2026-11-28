import assert from "node:assert/strict";
import test from "node:test";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import {
  COORDINATOR_TOOL_OPERATIONS,
  type CoordinatorToolOperation,
  SESSION_CHILD_ORPHANED_ERROR_CODE,
} from "@maiaos/sdk";
import { Effect, Fiber, Predicate } from "effect";
import { TestClock } from "effect/testing";

import type { Fleet } from "../fleet/index.js";
import {
  type CliNodeResult,
  makeCliNodeOperations,
} from "../local-node/index.js";
import { testEnvironment } from "../testing/cli.js";
import {
  scriptedConnection,
  scriptedConnector,
  scriptedTransport,
} from "../testing/scripted-node.js";

import { callCoordinator } from "./calls.js";
import {
  routeToolCall,
  TOOL_ROUTES,
  type ToolAnswer,
  type ToolReach,
} from "./routing.js";

const sessionId = `session_${"b".repeat(32)}`;
const projectId = `project_${"d".repeat(32)}`;
const approvalId = `approval_${"a".repeat(32)}`;
const workspaceId = `workspace_${"e".repeat(32)}`;
const turnA = `turn_${"1".repeat(32)}`;
const turnB = `turn_${"2".repeat(32)}`;

/** A Node: the IDs it holds, the tools its coordinator gate refuses, its list rows, what its observation says of itself, whether it fails at once or never answers. */
type FakeNode = {
  readonly denied?: readonly CoordinatorToolOperation[];
  readonly down?: boolean;
  readonly held?: readonly string[];
  readonly observed?: {
    readonly observedAt: string;
    readonly stallAfterSeconds: number;
  };
  readonly rows?: readonly string[];
  /** Its whole `session.show` result per Session ID; with it the Node shows no other Session. */
  readonly shows?: Readonly<Record<string, object>>;
  readonly silent?: boolean;
};

const failed = (code: string, message: string) => ({
  error: { code, message, retryable: code === "node_unavailable" },
  ok: false as const,
});

/** Every string an input names, nested or listed: what a fake Node checks it holds. */
const namedIds = (input: unknown): readonly string[] => {
  if (Predicate.isString(input)) return [input];
  if (Array.isArray(input)) return input.flatMap(namedIds);
  return Predicate.isObject(input)
    ? Object.values(input).flatMap(namedIds)
    : [];
};

/** A Node's answer: its gate first, then a list's rows or whether it holds the IDs named. */
const answerOf = (
  [name, node]: readonly [string, FakeNode],
  operation: CoordinatorToolOperation,
  ids: readonly string[],
): CliNodeResult<unknown> => {
  if (node.down === true) return failed("node_unavailable", `${name} is down.`);
  if (node.denied?.includes(operation) === true)
    return failed("role_denied", `${name} refuses ${operation}.`);
  if (operation === "session.show" && node.shows !== undefined) {
    const shown = node.shows[ids[0] ?? ""];
    return shown === undefined
      ? failed("resource_not_found", `${name} holds no ${ids.join(", ")}.`)
      : { ok: true, value: shown };
  }
  if (ids.length === 0 || operation === "session.observe")
    return {
      ok: true,
      value: {
        items: (node.rows ?? []).map((row) => ({ row })),
        method: operation,
        ...(operation === "session.observe" ? node.observed : undefined),
      },
    };
  return ids.every((id) => node.held?.includes(id) === true)
    ? { ok: true, value: { method: operation, node: name } }
    : failed("resource_not_found", `${name} holds no ${ids.join(", ")}.`);
};

/** A Node's coordinator reach, which records each call; a silent Node never answers. */
const reachOf =
  (name: string, node: FakeNode, calls: string[]): ToolReach =>
  (operation, input) =>
    Effect.suspend(() => {
      const ids = namedIds(input).filter((id) => id.includes("_"));
      calls.push([name, operation, ...ids].join(" "));
      return node.silent === true
        ? Effect.never
        : Effect.succeed(answerOf([name, node], operation, ids));
    });

/** This machine's Node and each remote one in `nodes`, which the registry lists in order. */
const fleet = (nodes: Readonly<Record<string, FakeNode>>) => {
  const calls: string[] = [];
  const reaches = new Map(
    Object.entries(nodes).map(([name, node]) => [
      name,
      reachOf(name, node, calls),
    ]),
  );
  const reach = (name: string) => reaches.get(name) ?? reachOf(name, {}, calls);
  const value: Fleet<ToolReach> = {
    bind: reach,
    chosen: false,
    listRemoteNodes: () =>
      Effect.sync(() => {
        calls.push("local node.remote.list");
        return {
          ok: true as const,
          value: {
            nodes: Object.keys(nodes)
              .filter((name) => name !== "local")
              .map((name) => ({ name })),
          },
        };
      }),
    local: { node: "local", reach: reach("local") },
  };
  return { calls, fleet: value };
};

const call = (
  routed: Fleet<ToolReach>,
  operation: CoordinatorToolOperation,
  input: unknown,
): Promise<ToolAnswer> =>
  Effect.runPromise(
    routeToolCall(routed, operation, input).pipe(
      Effect.provide(NodeCrypto.layer),
      Effect.provide(testEnvironment([])),
    ),
  );

const codeOf = (answer: ToolAnswer) => (answer.ok ? "ok" : answer.error.code);

const start = { commandId: "start-1", expectedRevision: "1", sessionId };

void test("every coordinator tool has a route, and no Routine mutation is one", () => {
  assert.deepEqual(
    [...TOOL_ROUTES.keys()].toSorted(),
    [...COORDINATOR_TOOL_OPERATIONS].toSorted(),
  );
  assert.deepEqual(
    [...TOOL_ROUTES.keys()].filter((operation) =>
      operation.startsWith("routine."),
    ),
    ["routine.list", "routine.runs", "routine.show"],
  );
});

void test("with one Node a tool call goes there unchanged, and a Node-local tool never reads the registry", async () => {
  const { calls, fleet: one } = fleet({ local: { held: [sessionId] } });
  assert.equal(codeOf(await call(one, "session.start", start)), "ok");
  const { calls: localOnly, fleet: many } = fleet({ alpha: {}, local: {} });
  assert.equal(codeOf(await call(many, "node.status", {})), "ok");
  assert.deepEqual(
    [calls, localOnly],
    [
      ["local node.remote.list", `local session.start ${sessionId}`],
      ["local node.status"],
    ],
  );
});

void test("an exact ID goes to the one Node that holds it, read or mutation, as that Node's coordinator gate decides", async () => {
  const { calls, fleet: routed } = fleet({
    alpha: { denied: ["session.start"], held: [sessionId] },
    beta: {},
    local: {},
  });
  const shown = await call(routed, "session.show", { sessionId });
  const started = await call(routed, "session.start", start);
  assert.deepEqual(shown, {
    ok: true,
    value: { method: "session.show", node: "alpha" },
  });
  assert.equal(codeOf(started), "role_denied");
  assert.deepEqual(
    calls.filter((line) => !line.includes("session.show")),
    [
      "local node.remote.list",
      "local node.remote.list",
      `alpha session.start ${sessionId}`,
    ],
  );
  assert.equal(calls.filter((line) => line.includes("session.show")).length, 7);
});

void test("an approval answer goes to the Node that holds the approval, and that Node's gate decides", async () => {
  const answer = {
    approvalId,
    commandId: "answer-1",
    decision: "deny",
    requestDigest: `sha256:${"d".repeat(64)}`,
  };
  const { calls, fleet: routed } = fleet({
    alpha: { held: [approvalId] },
    beta: {
      denied: ["approval.respond"],
      held: [`approval_${"b".repeat(32)}`],
    },
    local: {},
  });
  const answered = await call(routed, "approval.respond", answer);
  assert.deepEqual(answered, {
    ok: true,
    value: { method: "approval.respond", node: "alpha" },
  });
  assert.ok(calls.includes(`alpha approval.respond ${approvalId}`));
  assert.ok(!calls.includes(`local approval.respond ${approvalId}`));
});

void test("no holder, two holders or a silent Node refuse before any mutation is sent", async () => {
  const { calls, fleet: none } = fleet({ alpha: {}, local: {} });
  const { calls: twice, fleet: two } = fleet({
    alpha: { held: [sessionId] },
    beta: { held: [sessionId] },
    local: {},
  });
  const { calls: silent, fleet: down } = fleet({
    alpha: { down: true },
    local: {},
  });
  const answers = [
    await call(none, "session.start", start),
    await call(two, "session.start", start),
    await call(down, "session.start", start),
  ];
  assert.deepEqual(answers.map(codeOf), [
    "resource_not_found",
    "node_ambiguous",
    "node_unavailable",
  ]);
  assert.match(
    answers[1]?.ok === false ? answers[1].error.message : "",
    /on 2 Nodes: alpha, beta\. Serve that Node alone with 'maia --node <name> mcp' to choose one\./u,
  );
  assert.ok(
    [...calls, ...twice, ...silent].every(
      (line) => !line.includes("session.start"),
    ),
  );
});

void test("the protocol refuses invalid arguments before the registry is read or any Node is asked, even where two Nodes hold the ID", async () => {
  const sessionIds = Array.from(
    { length: 33 },
    (_, index) => `session_${String(index).padStart(32, "0")}`,
  );
  const { calls, fleet: routed } = fleet({
    alpha: { held: [sessionId, ...sessionIds] },
    beta: { held: [sessionId] },
    local: {},
  });
  const answers = [
    await call(routed, "session.observe", { sessionIds }),
    await call(routed, "session.start", { ...start, expectedRevision: 1 }),
  ];
  assert.deepEqual(
    [answers.map(codeOf), calls],
    [["invalid_argument", "invalid_argument"], []],
  );
});

void test("a list without an ID merges every Node's rows, labeled; a failed Node fails the call and keeps the others' rows; a cursor refuses", async () => {
  const { fleet: both } = fleet({
    alpha: { rows: ["a1"] },
    local: { rows: ["l1"] },
  });
  assert.deepEqual(await call(both, "project.list", { limit: 10 }), {
    ok: true,
    value: {
      items: [
        { node: "local", row: "l1" },
        { node: "alpha", row: "a1" },
      ],
      method: "project.list",
      nodes: [
        { node: "local", reachability: "reachable" },
        { node: "alpha", reachability: "reachable" },
      ],
    },
  });
  const { fleet: partial } = fleet({
    alpha: { down: true },
    local: { rows: ["l1"] },
  });
  const merged = await call(partial, "session.list", { limit: 10 });
  assert.equal(codeOf(merged), "node_unavailable");
  assert.deepEqual("result" in merged ? merged.result : undefined, {
    items: [{ node: "local", row: "l1" }],
    method: "session.list",
    nodes: [
      { node: "local", reachability: "reachable" },
      {
        error: {
          code: "node_unavailable",
          message: "alpha is down.",
          retryable: true,
        },
        node: "alpha",
        reachability: "unknown",
      },
    ],
  });
  const { calls, fleet: paged } = fleet({ alpha: {}, local: {} });
  const next = await call(paged, "project.list", {
    afterCursor: "5",
    limit: 10,
  });
  assert.deepEqual(
    [codeOf(next), calls],
    ["invalid_argument", ["local node.remote.list"]],
  );
});

void test("a merged observation keeps each Node's observedAt and stallAfterSeconds on its entry; one Node answers in the protocol's own shape", async () => {
  const local = {
    observed: {
      observedAt: "2026-10-30T01:00:00.000Z",
      stallAfterSeconds: 180,
    },
    rows: ["l1"],
  };
  const alpha = {
    observed: {
      observedAt: "2026-10-30T00:59:58.000Z",
      stallAfterSeconds: 300,
    },
    rows: ["a1"],
  };
  const { fleet: three } = fleet({ alpha, beta: { down: true }, local });
  const merged = await call(three, "session.observe", {});
  assert.deepEqual("result" in merged ? merged.result : undefined, {
    items: [
      { node: "local", row: "l1" },
      { node: "alpha", row: "a1" },
    ],
    method: "session.observe",
    nodes: [
      { node: "local", reachability: "reachable", ...local.observed },
      { node: "alpha", reachability: "reachable", ...alpha.observed },
      {
        error: failed("node_unavailable", "beta is down.").error,
        node: "beta",
        reachability: "unknown",
      },
    ],
  });
  const { fleet: one } = fleet({ local });
  assert.deepEqual(await call(one, "session.observe", {}), {
    ok: true,
    value: {
      items: [{ row: "l1" }],
      method: "session.observe",
      ...local.observed,
    },
  });
});

void test("a list scoped to an exact ID reads that ID's holder alone", async () => {
  const { calls, fleet: routed } = fleet({
    alpha: { held: [projectId] },
    local: {},
  });
  assert.equal(
    codeOf(await call(routed, "workspace.list", { limit: 10, projectId })),
    "ok",
  );
  assert.deepEqual(calls.at(-1), `alpha workspace.list ${projectId}`);
});

void test("a Session create stays on this machine's Node unless it names an exact Workspace ID; a Run ledger stays here, as its tasks do", async () => {
  const create = {
    commandId: "create-1",
    executor: "codex-cli",
    expectedRevision: "0",
  };
  const { calls, fleet: routed } = fleet({
    alpha: { held: [workspaceId] },
    local: { held: ["workspace_default"] },
  });
  await call(routed, "session.create", {
    ...create,
    workspaceId: "workspace_default",
  });
  await call(routed, "session.create", { ...create, workspaceId });
  await call(routed, "run.ledger.create", {
    commandId: "ledger-1",
    tasks: [],
    workspaceId,
  });
  assert.deepEqual(
    calls.filter((line) => line.includes(".create")),
    [
      "local session.create workspace_default",
      `alpha session.create ${workspaceId}`,
      `local run.ledger.create ${workspaceId}`,
    ],
  );
});

void test("an ID list goes to the Node that holds every ID, and IDs on two Nodes refuse", async () => {
  const { calls, fleet: routed } = fleet({
    alpha: { held: [turnA, turnB] },
    local: {},
  });
  const wait = { mode: "all", waitMilliseconds: 1 };
  assert.equal(
    codeOf(
      await call(routed, "turn.wait", { ...wait, turnIds: [turnA, turnB] }),
    ),
    "ok",
  );
  const { calls: split, fleet: apart } = fleet({
    alpha: { held: [turnA] },
    beta: { held: [turnB] },
    local: {},
  });
  const refused = await call(apart, "turn.wait", {
    ...wait,
    turnIds: [turnA, turnB],
  });
  assert.deepEqual(
    [codeOf(refused), calls.at(-1)],
    ["invalid_argument", `alpha turn.wait ${turnA} ${turnB}`],
  );
  assert.ok(split.every((line) => !line.includes("turn.wait")));
});

const parentId = `session_${"a".repeat(32)}`;
const at = "2026-11-26T10:00:00.000Z";

/** A Node's `session.show` result: the Session, with the parent's children on other Nodes. */
const shown = (
  session: {
    readonly id: string;
    readonly parentSessionId?: string;
    readonly state: string;
  },
  remoteChildren?: readonly object[],
) => ({
  method: "session.show",
  ...(remoteChildren === undefined ? {} : { remoteChildren }),
  session: {
    createdAt: at,
    executor: { connectionId: "connection_01", kind: "codex-cli" },
    projectId,
    revision: "1",
    schemaVersion: 4,
    updatedAt: at,
    workspaceId,
    workspaceRevision: "1",
    ...session,
  },
});

const endedChild = shown({
  id: sessionId,
  parentSessionId: parentId,
  state: "stopped",
});
const parentWith = (child: object) =>
  shown({ id: parentId, state: "running" }, [
    { linkedAt: at, node: "alpha", sessionId, ...child },
  ]);
const orphaned = parentWith({ orphanedAt: at, state: "orphaned" });
const claimed = {
  commandId: "resume-1",
  expectedRevision: "1",
  parent: { children: { live: 0, total: 1 }, sessionId: parentId },
  sessionId,
};
const resumesOf = (calls: readonly string[]) =>
  calls.filter((line) => line.includes("session.resume"));

void test("a coordinator's resume of an ended child reads its parent on every Node first: an orphan is refused before any resume is sent, whatever claim the call named (D-236)", async () => {
  const child = {
    held: [sessionId, parentId],
    shows: { [sessionId]: endedChild },
  };
  const { calls, fleet: orphan } = fleet({
    alpha: child,
    local: { shows: { [parentId]: orphaned } },
  });
  const refused = await call(orphan, "session.resume", claimed);
  assert.equal(codeOf(refused), SESSION_CHILD_ORPHANED_ERROR_CODE);
  assert.deepEqual(resumesOf(calls), []);
  assert.ok(calls.includes(`local session.show ${parentId}`));

  const { calls: after, fleet: reconciled } = fleet({
    alpha: child,
    local: { shows: { [parentId]: parentWith({ state: "linked" }) } },
  });
  assert.equal(codeOf(await call(reconciled, "session.resume", claimed)), "ok");
  assert.deepEqual(resumesOf(after), [
    `alpha session.resume ${sessionId} ${parentId}`,
  ]);
  assert.ok(
    after.indexOf(`local session.show ${parentId}`) <
      after.indexOf(`alpha session.resume ${sessionId} ${parentId}`),
  );
});

void test("with one Node a coordinator's resume takes the same wait, and a Session with no parent resumes with no claim", async () => {
  const { calls, fleet: one } = fleet({
    local: {
      held: [sessionId, parentId],
      shows: { [parentId]: orphaned, [sessionId]: endedChild },
    },
  });
  const refused = await call(one, "session.resume", claimed);
  assert.equal(codeOf(refused), SESSION_CHILD_ORPHANED_ERROR_CODE);
  assert.deepEqual(resumesOf(calls), []);

  const { calls: alone, fleet: root } = fleet({
    local: {
      held: [sessionId],
      shows: { [sessionId]: shown({ id: sessionId, state: "stopped" }) },
    },
  });
  assert.equal(codeOf(await call(root, "session.resume", claimed)), "ok");
  assert.deepEqual(alone, [
    "local node.remote.list",
    `local session.show ${sessionId}`,
    `local session.resume ${sessionId}`,
  ]);
});

/** One Node behind the real SDK client: it shows the ended child and its reconciled parent, refuses the rest, and `left` holds each request that left the SDK. */
const sdkNode = () => {
  const left: unknown[] = [];
  const shows: Readonly<Record<string, object>> = {
    [parentId]: parentWith({ state: "linked" }),
    [sessionId]: endedChild,
  };
  const transport = scriptedTransport((payload) => {
    const named =
      Predicate.hasProperty(payload, "parameters") &&
      Predicate.hasProperty(payload.parameters, "sessionId")
        ? shows[String(payload.parameters.sessionId)]
        : undefined;
    return Predicate.hasProperty(payload, "method") &&
      payload.method === "session.show" &&
      named !== undefined
      ? { ok: true, result: named }
      : { error: failed("role_denied", "Not now.").error, ok: false };
  }, left);
  const node = makeCliNodeOperations({
    connector: scriptedConnector(scriptedConnection(transport)),
    discoveryOptions: {},
  });
  const resumes = () =>
    left.filter(
      (payload) =>
        Predicate.hasProperty(payload, "method") &&
        payload.method === "session.resume",
    );
  return { reach: callCoordinator(node), resumes };
};

void test("over the real SDK client a coordinator's resume leaves with the claim the supervised path made, and the same claim handed to a Node's reach by a call with no types never leaves", async () => {
  const { reach, resumes } = sdkNode();
  const named: CoordinatorToolOperation = "session.resume";
  const forged = await Effect.runPromise(
    reach(named, claimed).pipe(
      Effect.provide(NodeCrypto.layer),
      Effect.provide(testEnvironment([])),
    ),
  );
  assert.equal(codeOf(forged), "invalid_argument");
  assert.deepEqual(resumes(), []);
  const supervised = await call(
    { chosen: true, local: { node: "local", reach } },
    "session.resume",
    claimed,
  );
  // The Node got the resume and refused it: the request left, claim and all.
  assert.equal(codeOf(supervised), "role_denied");
  assert.deepEqual(resumes(), [
    { method: "session.resume", parameters: claimed },
  ]);
});

void test("a Maia Session's history routes; a vendor session's stays on this machine", async () => {
  const { calls, fleet: routed } = fleet({
    alpha: { held: [sessionId] },
    local: {},
  });
  await call(routed, "session.history.read", {
    limit: 5,
    target: { kind: "session", sessionId },
  });
  await call(routed, "session.history.read", {
    limit: 5,
    target: { executor: "codex-cli", kind: "native", nativeId: "thread_1" },
  });
  assert.deepEqual(
    calls.filter((line) => line.includes("history")),
    [
      `alpha session.history.read ${sessionId}`,
      "local session.history.read thread_1",
    ],
  );
});

void test("a Node silent for 12 seconds refuses a routed call before it is sent and fails a merged list, naming that Node", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { calls, fleet: routed } = fleet({
        alpha: { silent: true },
        local: { held: [sessionId], rows: ["l1"] },
      });
      const afterDeadline = (
        operation: CoordinatorToolOperation,
        input: unknown,
      ) =>
        Effect.gen(function* () {
          const asked = yield* Effect.forkChild(
            routeToolCall(routed, operation, input),
          );
          yield* TestClock.adjust("12 seconds");
          return yield* Fiber.join(asked);
        });
      const started = yield* afterDeadline("session.start", start);
      const listed = yield* afterDeadline("project.list", { limit: 10 });
      assert.deepEqual(started, {
        error: {
          code: "node_unavailable",
          message: `${sessionId} could be on a Node that did not answer: alpha (Node alpha did not answer within 12s.). Retry, or serve that Node alone with 'maia --node <name> mcp'.`,
          retryable: true,
        },
        ok: false,
      });
      assert.deepEqual(
        [codeOf(listed), "result" in listed ? listed.result : undefined],
        [
          "node_unavailable",
          {
            items: [{ node: "local", row: "l1" }],
            method: "project.list",
            nodes: [
              { node: "local", reachability: "reachable" },
              {
                error: {
                  code: "node_unavailable",
                  message: "Node alpha did not answer within 12s.",
                  retryable: true,
                },
                node: "alpha",
                reachability: "unknown",
              },
            ],
          },
        ],
      );
      assert.ok(calls.every((line) => !line.includes("session.start")));
    }).pipe(
      Effect.provide(NodeCrypto.layer),
      Effect.provide(testEnvironment([])),
      Effect.provide(TestClock.layer()),
    ),
  ));
