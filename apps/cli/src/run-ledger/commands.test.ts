import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { Effect, Ref } from "effect";

import { type CliIo, makeCli } from "../index.js";
import {
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
} from "../testing/scripted-node.js";

const at = "2026-10-02T12:00:00.000Z";
const run = {
  createdAt: at,
  id: "run_01",
  schemaVersion: "maia.run-ledger/v1",
  state: "open",
  taskCounts: { active: 1, blocked: 1, ready: 0, stopped: 0, succeeded: 0 },
  workspaceId: "workspace_01",
} as const;
const dispatch = {
  createdAt: at,
  id: "dispatch_01",
  ordinal: 1,
  sessionId: "session_01",
  state: "active",
  turnId: "turn_01",
  updatedAt: at,
} as const;
const activeTask = {
  clientKey: "build",
  createdAt: at,
  dependencyTaskIds: [],
  dispatches: [dispatch],
  failedDispatches: 0,
  id: "task_01",
  revision: "2",
  runId: "run_01",
  schemaVersion: "maia.run-ledger/v1",
  state: "active",
  updatedAt: at,
} as const;
const blockedTask = {
  ...activeTask,
  clientKey: "test",
  dependencyTaskIds: ["task_01"],
  dispatches: [],
  id: "task_02",
  revision: "1",
  state: "blocked",
} as const;
const receipt = (method: string, target: string, revision: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: revision,
  commandId: "command_01",
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: {
    id: target,
    type: target.startsWith("run") ? "run_ledger" : "run_ledger_task",
  },
  updatedAt: at,
});
const settledTask = {
  ...activeTask,
  dispatches: [
    {
      ...dispatch,
      evidence: "All tests pass.",
      settledTurnId: "turn_01",
      state: "succeeded",
    },
  ],
  objective: "Build it.",
  revision: "3",
  state: "succeeded",
} as const;

const graph = {
  tasks: [
    { clientKey: "build", dependsOn: [], objective: "Build it." },
    { clientKey: "test", dependsOn: ["build"], objective: "Test it." },
  ],
};

const cases = [
  {
    argv: [
      "create",
      "--workspace",
      "workspace_01",
      "--graph-stdin",
      "--command-id",
      "command_01",
    ],
    parameters: {
      commandId: "command_01",
      ...graph,
      workspaceId: "workspace_01",
    },
    result: {
      commandId: "command_01",
      delivery: "new",
      method: "run.ledger.create",
      receipt: receipt("run.ledger.create", "run_01", "1"),
      run: {
        ...run,
        taskCounts: {
          active: 0,
          blocked: 1,
          ready: 1,
          stopped: 0,
          succeeded: 0,
        },
      },
      tasks: [
        { ...activeTask, dispatches: [], revision: "1", state: "ready" },
        blockedTask,
      ],
    },
    stdin: JSON.stringify(graph),
  },
  {
    argv: ["list", "--workspace", "workspace_01", "--limit", "5"],
    parameters: { limit: 5, workspaceId: "workspace_01" },
    result: { items: [run], method: "run.ledger.list" },
  },
  {
    argv: ["task", "list", "--run", "run_01", "--ready"],
    parameters: { ready: true, runId: "run_01" },
    result: { items: [], method: "run.ledger.task.list", run },
  },
  {
    argv: ["task", "show", "task_01", "--run", "run_01"],
    parameters: { runId: "run_01", taskId: "task_01" },
    result: { method: "run.ledger.task.show", task: settledTask },
  },
  {
    argv: [
      "task",
      "dispatch",
      "task_01",
      "--run",
      "run_01",
      "--session",
      "session_01",
      "--expected-task-revision",
      "1",
      "--expected-session-revision",
      "3",
      "--command-id",
      "command_01",
    ],
    parameters: {
      commandId: "command_01",
      expectedSessionRevision: "3",
      expectedTaskRevision: "1",
      runId: "run_01",
      sessionId: "session_01",
      taskId: "task_01",
    },
    result: {
      commandId: "command_01",
      delivery: "new",
      dispatch,
      method: "run.ledger.task.dispatch",
      receipt: receipt("run.ledger.task.dispatch", "task_01", "2"),
      task: activeTask,
      turn: {
        createdAt: at,
        id: "turn_01",
        input: { text: "Build it.", type: "text" },
        revision: "1",
        schemaVersion: 1,
        sessionId: "session_01",
        sessionRevision: "4",
        state: "queued",
        updatedAt: at,
      },
    },
  },
  {
    argv: [
      "task",
      "settle",
      "task_01",
      "--run",
      "run_01",
      "--session",
      "session_01",
      "--outcome",
      "succeeded",
      "--expected-task-revision",
      "2",
      "--evidence-stdin",
      "--command-id",
      "command_01",
    ],
    parameters: {
      commandId: "command_01",
      evidence: "All tests pass.",
      expectedTaskRevision: "2",
      outcome: "succeeded",
      runId: "run_01",
      sessionId: "session_01",
      taskId: "task_01",
    },
    result: {
      commandId: "command_01",
      delivery: "new",
      method: "run.ledger.task.settle",
      receipt: receipt("run.ledger.task.settle", "task_01", "3"),
      task: settledTask,
    },
    stdin: "All tests pass.",
  },
] as const;

const fixture = (result: unknown, stdin?: string) =>
  Effect.gen(function* () {
    const stdout = yield* Ref.make<readonly string[]>([]);
    const stderr = yield* Ref.make<readonly string[]>([]);
    const requests = yield* Ref.make<readonly unknown[]>([]);
    const io: CliIo = {
      stderr: (text) => {
        Effect.runSync(Ref.update(stderr, (values) => [...values, text]));
      },
      ...(stdin === undefined ? {} : { stdin: () => Effect.succeed(stdin) }),
      stdout: (text) => {
        Effect.runSync(Ref.update(stdout, (values) => [...values, text]));
      },
    };
    const transport = {
      request: (envelope: {
        readonly messageId: string;
        readonly payload: unknown;
      }) =>
        Effect.runPromise(
          Ref.update(requests, (values) => [...values, envelope.payload]).pipe(
            Effect.as({
              correlationId: envelope.messageId,
              kind: "response" as const,
              messageId: "response_01",
              payload: { ok: true as const, result },
              protocolVersion: MAIA_PROTOCOL_VERSION,
            }),
          ),
        ),
    };
    const cli = makeCli(
      scriptedDependencies(scriptedConnector(scriptedConnection(transport))),
    );
    return {
      requests,
      run: (argv: readonly string[]) => cli(argv, "0.0.0", io),
      stderr,
      stdout,
    };
  });

cases.forEach((entry) => {
  void test(`run ledger ${entry.argv.slice(0, 2).join(" ")} maps to one SDK operation`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = yield* fixture(
          entry.result,
          "stdin" in entry ? entry.stdin : undefined,
        );
        assert.equal(
          yield* output.run(["--json", "run", "ledger", ...entry.argv]),
          0,
        );
        assert.deepEqual(yield* Ref.get(output.requests), [
          { method: entry.result.method, parameters: entry.parameters },
        ]);
        assert.deepEqual(JSON.parse((yield* Ref.get(output.stdout)).join("")), {
          ok: true,
          result: { command: entry.result.method, result: entry.result },
        });
        assert.deepEqual(yield* Ref.get(output.stderr), []);
      }),
    ));
});

void test("run ledger text output names each Task's state, revision and last dispatch", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture({
        items: [activeTask, blockedTask],
        method: "run.ledger.task.list",
        run,
      });
      assert.equal(
        yield* output.run(["run", "ledger", "task", "list", "--run", "run_01"]),
        0,
      );
      assert.equal(
        (yield* Ref.get(output.stdout)).join(""),
        [
          "run_01\topen\tactive=1 blocked=1",
          "TASK     KEY    STATE    REVISION  FAILED  DISPATCH",
          "task_01  build  active   2         0       active:session_01:turn_01",
          "task_02  test   blocked  1         0       -",
          "",
        ].join("\n"),
      );
    }),
  ));

void test("run ledger rejects a bad outcome, a missing graph flag and an unknown action before any request", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture({}, "evidence");
      const exits = [
        yield* output.run([
          "run",
          "ledger",
          "task",
          "settle",
          "task_01",
          "--run",
          "run_01",
          "--session",
          "session_01",
          "--outcome",
          "stopped",
          "--expected-task-revision",
          "2",
          "--evidence-stdin",
        ]),
        yield* output.run([
          "run",
          "ledger",
          "create",
          "--workspace",
          "workspace_01",
        ]),
        yield* output.run([
          "run",
          "ledger",
          "task",
          "cancel",
          "--run",
          "run_01",
        ]),
      ];
      assert.deepEqual(exits, [64, 64, 64]);
      assert.deepEqual(yield* Ref.get(output.requests), []);
    }),
  ));
