import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { Effect, Ref } from "effect";

import { leafExample, treeNodes } from "../command-tree/index.js";
import { type CliIo, makeCli } from "../index.js";
import {
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
} from "../testing/scripted-node.js";

import { BOARD_TREE } from "./tree/index.js";

const at = "2026-11-23T09:00:00.000Z";
const operator = { id: "actor_local_user", kind: "person" } as const;
const token = "t".repeat(43);
const readyTask = {
  createdAt: at,
  id: "task_01",
  labels: [{ key: "area", value: "auth" }],
  ownedBy: "board",
  path: "dev/api",
  priority: "normal",
  revision: "1",
  schemaVersion: "maia.board/v1",
  state: "ready",
  text: "Fix the login.",
  title: "Fix the login.",
  updatedAt: at,
  workspaceId: "workspace_01",
} as const;
const claimedTask = {
  ...readyTask,
  claim: {
    binding: "lease",
    claimant: { agent: "reviewer", kind: "session", via: operator },
    claimedAt: at,
    leaseExpiresAt: "2026-11-23T09:10:00.000Z",
  },
  revision: "2",
  state: "claimed",
} as const;
const change = <
  TTask extends { readonly id: string; readonly revision: string },
>(
  method: string,
  task: TTask,
) => ({
  commandId: "command_01",
  delivery: "new",
  method,
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: task.revision,
    commandId: "command_01",
    createdAt: at,
    eventCursor: "1",
    method,
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: task.id, type: "board_task" },
    updatedAt: at,
  },
  task,
});
const held = [
  "--claim-token-stdin",
  "--expected-revision",
  "2",
  "--command-id",
  "command_01",
] as const;

const cases = [
  {
    argv: [
      "create",
      "--workspace",
      "workspace_01",
      "--path",
      "dev/api",
      "--text",
      "Fix the login.",
      "--label",
      "area=auth",
      "--command-id",
      "command_01",
    ],
    parameters: {
      commandId: "command_01",
      labels: [{ key: "area", value: "auth" }],
      path: "dev/api",
      text: "Fix the login.",
      workspaceId: "workspace_01",
    },
    result: change("board.task.create", readyTask),
  },
  {
    argv: [
      "create",
      "--workspace",
      "workspace_01",
      "--path",
      "ops/release",
      "--text",
      "Fix the login.",
      "--needs",
      "task_00",
      "--needs=task_02",
      "--command-id",
      "command_01",
    ],
    parameters: {
      commandId: "command_01",
      needs: ["task_00", "task_02"],
      path: "ops/release",
      text: "Fix the login.",
      workspaceId: "workspace_01",
    },
    result: change("board.task.create", {
      ...readyTask,
      needs: ["task_00", "task_02"],
      path: "ops/release",
      state: "waiting",
    }),
  },
  {
    argv: [
      "claim",
      "--workspace",
      "workspace_01",
      "--path",
      "dev",
      "--label",
      "area=auth",
      "--lease",
      "10m",
      "--as",
      "reviewer",
      "--command-id",
      "command_01",
    ],
    parameters: {
      as: "reviewer",
      commandId: "command_01",
      labels: [{ key: "area", value: "auth" }],
      leaseSeconds: 600,
      path: "dev",
      workspaceId: "workspace_01",
    },
    result: { ...change("board.task.claim", claimedTask), claimToken: token },
  },
  {
    argv: [
      "claim",
      "task_01",
      "--expected-revision",
      "1",
      "--as",
      "reviewer",
      "--command-id",
      "command_01",
    ],
    parameters: {
      as: "reviewer",
      commandId: "command_01",
      expectedRevision: "1",
      taskId: "task_01",
    },
    result: { ...change("board.task.claim", claimedTask), claimToken: token },
  },
  {
    argv: ["renew", "task_01", "--lease", "1h", ...held],
    parameters: {
      claimToken: token,
      commandId: "command_01",
      expectedRevision: "2",
      leaseSeconds: 3600,
      taskId: "task_01",
    },
    result: change("board.task.renew", { ...claimedTask, revision: "3" }),
  },
  {
    argv: ["complete", "task_01", "--result", "Done.", ...held],
    parameters: {
      claimToken: token,
      commandId: "command_01",
      expectedRevision: "2",
      result: "Done.",
      taskId: "task_01",
    },
    result: change("board.task.complete", {
      ...readyTask,
      result: "Done.",
      revision: "3",
      state: "completed",
    }),
  },
  {
    argv: ["fail", "task_01", "--reason", "The build broke.", ...held],
    parameters: {
      claimToken: token,
      commandId: "command_01",
      expectedRevision: "2",
      reason: "The build broke.",
      taskId: "task_01",
    },
    result: change("board.task.fail", {
      ...readyTask,
      reason: "The build broke.",
      revision: "3",
      state: "failed",
    }),
  },
  {
    argv: ["release", "task_01", ...held],
    parameters: {
      claimToken: token,
      commandId: "command_01",
      expectedRevision: "2",
      taskId: "task_01",
    },
    result: change("board.task.release", { ...readyTask, revision: "3" }),
  },
  {
    argv: [
      "cancel",
      "task_01",
      "--expected-revision",
      "2",
      "--as",
      "planner",
      "--command-id",
      "command_01",
    ],
    parameters: {
      as: "planner",
      commandId: "command_01",
      expectedRevision: "2",
      taskId: "task_01",
    },
    result: change("board.task.cancel", {
      ...readyTask,
      revision: "3",
      state: "cancelled",
    }),
  },
  {
    argv: [
      "reopen",
      "task_01",
      "--expected-revision",
      "3",
      "--command-id",
      "command_01",
    ],
    parameters: {
      commandId: "command_01",
      expectedRevision: "3",
      taskId: "task_01",
    },
    result: change("board.task.reopen", { ...readyTask, revision: "4" }),
  },
] as const;

const { text: _text, ...claimedSummary } = claimedTask;
const listResult = {
  items: [claimedSummary],
  method: "board.task.list",
  nextCursor: "7",
};
const showResult = {
  activity: [],
  messages: [
    {
      author: operator,
      createdAt: at,
      id: "task_01",
      labels: [],
      links: [],
      schemaVersion: "maia.board/v1",
      text: "Fix the login.",
      threadId: "task_01",
    },
  ],
  method: "board.task.show",
  replyCount: 0,
  task: claimedTask,
};

/** Reads: their parameters reach the Node without `--as`, which the CLI echoes beside the result. */
const reads = [
  {
    argv: [
      "list",
      "--workspace",
      "workspace_01",
      "--path",
      "dev",
      "--state",
      "claimed",
      "--label",
      "area=auth",
      "--label",
      "size=s",
      "--limit",
      "5",
      "--after",
      "3",
      "--as",
      "reviewer",
    ],
    parameters: {
      afterCursor: "3",
      labels: [
        { key: "area", value: "auth" },
        { key: "size", value: "s" },
      ],
      limit: 5,
      path: "dev",
      state: "claimed",
      workspaceId: "workspace_01",
    },
    result: listResult,
  },
  {
    argv: [
      "show",
      "task_01",
      "--limit",
      "50",
      "--after",
      "3",
      "--as",
      "reviewer",
    ],
    parameters: { afterCursor: "3", limit: 50, taskId: "task_01" },
    result: showResult,
  },
] as const;

type Answer =
  | {
      readonly error: {
        readonly code: string;
        readonly message: string;
        readonly retryable: boolean;
      };
      readonly ok: false;
    }
  | { readonly ok: true; readonly result: unknown };

const fixture = (answer: Answer, input = `${token}\n`) =>
  Effect.gen(function* () {
    const stdout = yield* Ref.make<readonly string[]>([]);
    const stderr = yield* Ref.make<readonly string[]>([]);
    const requests = yield* Ref.make<readonly unknown[]>([]);
    const stdin = yield* Ref.make<readonly string[]>([]);
    const io: CliIo = {
      stderr: (text) => {
        Effect.runSync(Ref.update(stderr, (values) => [...values, text]));
      },
      stdin: (request) =>
        Ref.update(stdin, (labels) => [...labels, request.label]).pipe(
          Effect.as(input),
        ),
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
              payload: answer,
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
      stdin,
      stdout,
    };
  });

cases.forEach((entry) => {
  void test(`board tasks ${entry.argv.slice(0, 2).join(" ")} maps to one SDK operation`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = yield* fixture({ ok: true, result: entry.result });
        assert.equal(
          yield* output.run(["--json", "board", "tasks", ...entry.argv]),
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
        assert.deepEqual(
          yield* Ref.get(output.stdin),
          new Set<string>(entry.argv).has("--claim-token-stdin")
            ? ["claim token"]
            : [],
        );
      }),
    ));
});

reads.forEach((entry) => {
  void test(`board tasks ${entry.argv[0]} takes --as, echoes it and sends no agent to the Node`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const json = yield* fixture({ ok: true, result: entry.result });
        assert.equal(
          yield* json.run(["--json", "board", "tasks", ...entry.argv]),
          0,
        );
        assert.deepEqual(yield* Ref.get(json.requests), [
          { method: entry.result.method, parameters: entry.parameters },
        ]);
        assert.deepEqual(JSON.parse((yield* Ref.get(json.stdout)).join("")), {
          ok: true,
          result: {
            as: "reviewer",
            command: entry.result.method,
            result: entry.result,
          },
        });
        const text = yield* fixture({ ok: true, result: entry.result });
        assert.equal(yield* text.run(["board", "tasks", ...entry.argv]), 0);
        assert.match(
          (yield* Ref.get(text.stdout)).join(""),
          /task_01\s+claimed\s[\s\S]*\nas: reviewer\n$/u,
        );
      }),
    ));
});

/** A task a Session holds, for the `--session` and `--project` lists. */
const heldBy = (sessionId: string) => ({
  ...claimedSummary,
  claim: {
    ...claimedSummary.claim,
    claimant: { ...claimedSummary.claim.claimant, sessionId },
  },
});

void test("board tasks list --session and --project list held tasks, alone and together", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const result = {
        items: [heldBy("session_01")],
        method: "board.task.list",
      };
      const scopes = [
        [["--session", "session_01"], { sessionId: "session_01" }],
        [["--project", "project_01"], { projectId: "project_01" }],
        [
          ["--session", "session_01", "--project", "project_01"],
          { projectId: "project_01", sessionId: "session_01" },
        ],
        [
          ["--workspace", "workspace_01", "--session", "session_01"],
          { sessionId: "session_01", workspaceId: "workspace_01" },
        ],
      ] as const;
      yield* Effect.forEach(scopes, ([argv, parameters]) =>
        Effect.gen(function* () {
          const json = yield* fixture({ ok: true, result });
          assert.equal(
            yield* json.run(["--json", "board", "tasks", "list", ...argv]),
            0,
          );
          assert.deepEqual(yield* Ref.get(json.requests), [
            {
              method: "board.task.list",
              parameters: { ...parameters, limit: 20 },
            },
          ]);
          assert.deepEqual(JSON.parse((yield* Ref.get(json.stdout)).join("")), {
            ok: true,
            result: { command: "board.task.list", result },
          });
          const text = yield* fixture({ ok: true, result });
          assert.equal(yield* text.run(["board", "tasks", "list", ...argv]), 0);
          assert.equal(
            (yield* Ref.get(text.stdout)).join(""),
            [
              "TASK     STATE    REVISION  PATH     CLAIMANT                                    TITLE",
              "task_01  claimed  2         dev/api  reviewer via actor_local_user (session_01)  Fix the login.",
              "",
            ].join("\n"),
          );
        }),
      );
      const unscoped = yield* fixture({ ok: true, result });
      assert.equal(yield* unscoped.run(["board", "tasks", "list"]), 64);
      assert.deepEqual(yield* Ref.get(unscoped.requests), []);
      assert.match(
        (yield* Ref.get(unscoped.stderr)).join(""),
        /Name the tasks to list with --workspace, --session, --project or --in-project\./u,
      );
      const other = yield* fixture({
        ok: true,
        result: { items: [heldBy("session_02")], method: "board.task.list" },
      });
      assert.notEqual(
        yield* other.run([
          "--json",
          "board",
          "tasks",
          "list",
          "--session",
          "session_01",
        ]),
        0,
      );
      assert.doesNotMatch(
        (yield* Ref.get(other.stdout)).join(""),
        /session_02/u,
      );
    }),
  ));

void test("board tasks claim prints the task, its claimant, its lease and the claim token", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture({ ok: true, result: cases[2].result });
      assert.equal(
        yield* output.run([
          "board",
          "tasks",
          "claim",
          "--workspace",
          "workspace_01",
          "--path",
          "dev",
          "--as",
          "reviewer",
          "--command-id",
          "command_01",
        ]),
        0,
      );
      assert.equal(
        (yield* Ref.get(output.stdout)).join(""),
        [
          "task_01\tclaimed\trevision=2\tdev/api\tFix the login.",
          "claimant: reviewer via actor_local_user",
          "lease until: 2026-11-23T09:10:00.000Z",
          `claim token: ${token}`,
          "",
        ].join("\n"),
      );
    }),
  ));

void test("board tasks prints the refusal's reason and the next command, in text and JSON", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const refusal = {
        error: {
          code: "claim_lost",
          message: "The claim on this task ended.",
          retryable: false,
        },
        ok: false,
      } as const;
      const argv = ["board", "tasks", "complete", "task_01", ...held];
      const text = yield* fixture(refusal);
      assert.equal(yield* text.run(argv), 70);
      assert.equal(
        (yield* Ref.get(text.stderr)).join(""),
        "maia: The claim on this task ended.\nReason: claim_lost. Next: maia board tasks show task_01\n",
      );
      const json = yield* fixture(refusal);
      assert.equal(yield* json.run(["--json", ...argv]), 70);
      assert.deepEqual(JSON.parse((yield* Ref.get(json.stderr)).join("")), {
        error: refusal.error,
        hint: "Reason: claim_lost. Next: maia board tasks show task_01",
        ok: false,
      });
    }),
  ));

void test("board tasks exits 75 when nothing is ready, and names the list to read", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture({
        error: {
          code: "board_no_ready_task",
          message: "No task under dev is ready to claim.",
          retryable: true,
        },
        ok: false,
      });
      assert.equal(
        yield* output.run([
          "board",
          "tasks",
          "claim",
          "--workspace",
          "workspace_01",
          "--path",
          "dev",
        ]),
        75,
      );
      assert.equal(
        (yield* Ref.get(output.stderr)).join(""),
        "maia: No task under dev is ready to claim.\nReason: board_no_ready_task. Next: maia board tasks list --workspace <workspace-id> --state ready\n",
      );
    }),
  ));

const refusalOf = (code: string, retryable = false) =>
  ({
    error: { code, message: `Refused: ${code}.`, retryable },
    ok: false,
  }) as const;

void test("board tasks names the reason of every refusal, and the next command where one helps", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const complete = ["board", "tasks", "complete", "task_01", ...held];
      const create = [
        "board",
        "tasks",
        "create",
        "--workspace",
        "workspace_01",
        "--path",
        "dev",
        "--text",
        "Fix.",
        "--command-id",
        "command_07",
      ];
      const cases = [
        [
          complete,
          "board_revision_conflict",
          70,
          "Reason: board_revision_conflict. Next: maia board tasks show task_01",
        ],
        [
          create,
          "board_limit_exceeded",
          70,
          "Reason: board_limit_exceeded. Next: maia board tasks create --help",
        ],
        [
          create,
          "role_denied",
          77,
          "Reason: role_denied. Next: maia context show",
        ],
        [
          create,
          "storage_conflict",
          70,
          "Reason: storage_conflict. Next: maia receipt show command_07",
        ],
        [complete, "resource_not_found", 66, "Reason: resource_not_found."],
      ] as const;
      const seen = yield* Effect.forEach(cases, ([argv, code]) =>
        Effect.gen(function* () {
          const output = yield* fixture(refusalOf(code));
          const exit = yield* output.run(argv);
          const stderr = (yield* Ref.get(output.stderr)).join("");
          return [exit, stderr.split("\n")[1]] as const;
        }),
      );
      assert.deepEqual(
        seen,
        cases.map((entry) => [entry[2], entry[3]]),
      );
    }),
  ));

void test("board tasks takes a claim token on standard input alone, never as an argument", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture({ ok: true, result: {} });
      const exits = [
        yield* output.run([
          "board",
          "tasks",
          "complete",
          "task_01",
          "--claim-token",
          token,
          "--expected-revision",
          "2",
        ]),
        yield* output.run([
          "board",
          "tasks",
          "complete",
          "task_01",
          "--expected-revision",
          "2",
        ]),
        yield* output.run([
          "board",
          "tasks",
          "fail",
          "task_01",
          "--claim-token-stdin",
          "--expected-revision",
          "2",
        ]),
      ];
      assert.deepEqual(exits, [64, 64, 64]);
      assert.deepEqual(yield* Ref.get(output.stdin), []);
      assert.deepEqual(yield* Ref.get(output.requests), []);
    }),
  ));

void test("board tasks refuses a mixed claim, a bad lease and a bad state before any request", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture({ ok: true, result: {} });
      const exits = [
        yield* output.run([
          "board",
          "tasks",
          "claim",
          "task_01",
          "--expected-revision",
          "1",
          "--path",
          "dev",
        ]),
        yield* output.run([
          "board",
          "tasks",
          "claim",
          "--workspace",
          "workspace_01",
          "--path",
          "dev",
          "--lease",
          "2h",
        ]),
        yield* output.run([
          "board",
          "tasks",
          "list",
          "--workspace",
          "workspace_01",
          "--state",
          "done",
        ]),
        yield* output.run(["board", "tasks", "renew", "task_01"]),
      ];
      assert.deepEqual(exits, [64, 64, 64, 64]);
      assert.deepEqual(yield* Ref.get(output.requests), []);
    }),
  ));

const agent = `agent_${"a".repeat(32)}`;
const revised = ["--expected-revision", "1", "--command-id", "command_01"];
const owned = (method: string, update: object = {}) =>
  change(method, { ...readyTask, revision: "2", ...update });
const line = (state: string, revision: string) =>
  `task_01\t${state}\trevision=${revision}\tdev/api\tFix the login.\n`;

void test("board tasks assign keeps a task for one Agent or returns it to the pool", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const assigned = owned("board.task.assign", { assignee: agent });
      const output = yield* fixture({ ok: true, result: assigned });
      const argv = ["board", "tasks", "assign", "task_01"];
      assert.equal(yield* output.run([...argv, "--for", agent, ...revised]), 0);
      assert.equal(
        (yield* Ref.get(output.stdout)).join(""),
        `${line("ready", "2")}assignee: ${agent}\n`,
      );
      const pooled = owned("board.task.assign");
      const pool = yield* fixture({ ok: true, result: pooled });
      assert.equal(
        yield* pool.run([
          "--json",
          ...argv,
          "--pool",
          "--as",
          "planner",
          ...revised,
        ]),
        0,
      );
      assert.deepEqual(JSON.parse((yield* Ref.get(pool.stdout)).join("")), {
        ok: true,
        result: { command: "board.task.assign", result: pooled },
      });
      const parameters = {
        commandId: "command_01",
        expectedRevision: "1",
        taskId: "task_01",
      };
      assert.deepEqual(
        [
          ...(yield* Ref.get(output.requests)),
          ...(yield* Ref.get(pool.requests)),
        ],
        [
          {
            method: "board.task.assign",
            parameters: { ...parameters, assignee: agent },
          },
          {
            method: "board.task.assign",
            parameters: { ...parameters, as: "planner", pool: true },
          },
        ],
      );
    }),
  ));

void test("board tasks create <thread-id> turns the thread into a task with the needs given", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const promoted = change("board.task.promote", {
        ...readyTask,
        needs: ["task_00"],
        state: "waiting",
      });
      const output = yield* fixture({ ok: true, result: promoted });
      assert.equal(
        yield* output.run([
          "board",
          "tasks",
          "create",
          "task_01",
          "--workspace",
          "workspace_01",
          "--needs",
          "task_00",
          "--command-id",
          "command_01",
        ]),
        0,
      );
      assert.deepEqual(yield* Ref.get(output.requests), [
        {
          method: "board.task.promote",
          parameters: {
            commandId: "command_01",
            needs: ["task_00"],
            threadId: "task_01",
            workspaceId: "workspace_01",
          },
        },
      ]);
      assert.equal(
        (yield* Ref.get(output.stdout)).join(""),
        `${line("waiting", "1")}needs: task_00\n`,
      );
      const json = yield* fixture({ ok: true, result: promoted });
      assert.equal(
        yield* json.run([
          "--json",
          "board",
          "tasks",
          "create",
          "task_01",
          "--workspace",
          "workspace_01",
          "--needs",
          "task_00",
          "--as",
          "planner",
          "--command-id",
          "command_01",
        ]),
        0,
      );
      assert.deepEqual(JSON.parse((yield* Ref.get(json.stdout)).join("")), {
        ok: true,
        result: { command: "board.task.promote", result: promoted },
      });
      assert.deepEqual(yield* Ref.get(json.requests), [
        {
          method: "board.task.promote",
          parameters: {
            as: "planner",
            commandId: "command_01",
            needs: ["task_00"],
            threadId: "task_01",
            workspaceId: "workspace_01",
          },
        },
      ]);
    }),
  ));

void test("board tasks needs replaces what a task waits on, or with --none leaves it waiting on none", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const waiting = owned("board.task.needs.replace", {
        needs: ["task_02", "task_03"],
        state: "waiting",
      });
      const output = yield* fixture({ ok: true, result: waiting });
      const argv = ["board", "tasks", "needs", "task_01"];
      assert.equal(
        yield* output.run([...argv, "task_02", "task_03", ...revised]),
        0,
      );
      assert.equal(
        (yield* Ref.get(output.stdout)).join(""),
        `${line("waiting", "2")}needs: task_02 task_03\n`,
      );
      const cleared = owned("board.task.needs.replace");
      const none = yield* fixture({ ok: true, result: cleared });
      assert.equal(
        yield* none.run([
          "--json",
          ...argv,
          "--none",
          "--as",
          "planner",
          ...revised,
        ]),
        0,
      );
      assert.deepEqual(JSON.parse((yield* Ref.get(none.stdout)).join("")), {
        ok: true,
        result: { command: "board.task.needs.replace", result: cleared },
      });
      const parameters = {
        commandId: "command_01",
        expectedRevision: "1",
        taskId: "task_01",
      };
      assert.deepEqual(
        [
          ...(yield* Ref.get(output.requests)),
          ...(yield* Ref.get(none.requests)),
        ],
        [
          {
            method: "board.task.needs.replace",
            parameters: { ...parameters, needs: ["task_02", "task_03"] },
          },
          {
            method: "board.task.needs.replace",
            parameters: { ...parameters, as: "planner", needs: [] },
          },
        ],
      );
    }),
  ));

void test("board tasks create files a triage task at a priority, and assign keeps one for a person", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const triage = change("board.task.create", {
        ...readyTask,
        priority: "high",
        state: "triage",
      });
      const filed = yield* fixture({ ok: true, result: triage });
      assert.equal(
        yield* filed.run([
          "board",
          "tasks",
          "create",
          "--workspace",
          "workspace_01",
          "--path",
          "dev/api",
          "--text",
          "Fix the login.",
          "--priority",
          "high",
          "--triage",
          "--command-id",
          "command_01",
        ]),
        0,
      );
      assert.equal(
        (yield* Ref.get(filed.stdout)).join(""),
        "task_01\ttriage\trevision=1\tdev/api\tFix the login.\npriority: high\n",
      );
      const kept = owned("board.task.assign", {
        personAssignee: "actor_person_02",
      });
      const person = yield* fixture({ ok: true, result: kept });
      assert.equal(
        yield* person.run([
          "board",
          "tasks",
          "assign",
          "task_01",
          "--person",
          "actor_person_02",
          ...revised,
        ]),
        0,
      );
      assert.equal(
        (yield* Ref.get(person.stdout)).join(""),
        `${line("ready", "2")}person: actor_person_02\n`,
      );
      assert.deepEqual(
        [
          ...(yield* Ref.get(filed.requests)),
          ...(yield* Ref.get(person.requests)),
        ],
        [
          {
            method: "board.task.create",
            parameters: {
              commandId: "command_01",
              path: "dev/api",
              priority: "high",
              text: "Fix the login.",
              triage: true,
              workspaceId: "workspace_01",
            },
          },
          {
            method: "board.task.assign",
            parameters: {
              commandId: "command_01",
              expectedRevision: "1",
              personAssignee: "actor_person_02",
              taskId: "task_01",
            },
          },
        ],
      );
    }),
  ));

void test("board tasks update sends each named field at the revision and prints the task", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const reviewed = change("board.task.update", {
        ...claimedTask,
        priority: "urgent",
        revision: "3",
        state: "in_review",
      });
      const output = yield* fixture({ ok: true, result: reviewed });
      assert.equal(
        yield* output.run([
          "board",
          "tasks",
          "update",
          "task_01",
          "--priority",
          "urgent",
          "--state",
          "in_review",
          "--label",
          "area=auth",
          "--expected-revision",
          "2",
          "--command-id",
          "command_01",
        ]),
        0,
      );
      assert.equal(
        (yield* Ref.get(output.stdout)).join(""),
        [
          "task_01\tin_review\trevision=3\tdev/api\tFix the login.",
          "priority: urgent",
          "claimant: reviewer via actor_local_user",
          "lease until: 2026-11-23T09:10:00.000Z",
          "",
        ].join("\n"),
      );
      assert.deepEqual(yield* Ref.get(output.requests), [
        {
          method: "board.task.update",
          parameters: {
            commandId: "command_01",
            expectedRevision: "2",
            labels: [{ key: "area", value: "auth" }],
            priority: "urgent",
            state: "in_review",
            taskId: "task_01",
          },
        },
      ]);
    }),
  ));

void test("board tasks update, create and list refuse an empty update, an unknown priority or state before any request", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture({
        ok: true,
        result: owned("board.task.update"),
      });
      const forms = [
        ["update", "task_01", ...revised],
        ["update", "task_01", "--priority", "highest", ...revised],
        ["update", "task_01", "--state", "ready", ...revised],
        ["update", "task_01", "--text", "Fix it."],
        ["create", "task_01", "--workspace", "workspace_01", "--triage"],
        ["list", "--workspace", "workspace_01", "--state", "review"],
      ];
      const exits = yield* Effect.forEach(forms, (argv) =>
        output.run(["board", "tasks", ...argv]),
      );
      assert.deepEqual(
        exits,
        forms.map(() => 64),
      );
      const stderr = (yield* Ref.get(output.stderr)).join("");
      assert.match(
        stderr,
        /Give at least one of --text, --label, --path, --priority or --state\./u,
      );
      assert.match(
        stderr,
        /Option '--priority' must be urgent, high, normal, low\./u,
      );
      assert.match(
        stderr,
        /Option '--state' must be accepted, in_review or claimed\./u,
      );
      assert.match(
        stderr,
        /A thread becomes a ready or waiting task at normal priority/u,
      );
      assert.match(stderr, /Option '--state' must be triage, waiting, ready/u);
      assert.deepEqual(yield* Ref.get(output.requests), []);
    }),
  ));

void test("board tasks assign, create <thread-id> and needs refuse an ambiguous form before any request", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const output = yield* fixture({
        ok: true,
        result: owned("board.task.assign"),
      });
      const forms = [
        ["assign", "task_01", ...revised],
        ["assign", "task_01", "--for", agent, "--pool", ...revised],
        ["assign", "task_01", "--for", "reviewer", ...revised],
        ["assign", "task_01", "--for", agent, "--person", "p", ...revised],
        ["needs", "task_01", ...revised],
        ["needs", "task_01", "task_02", "--none", ...revised],
        ["create", "task_01", "--workspace", "workspace_01", "--text", "A."],
        ["create", "task_01", "task_02", "--workspace", "workspace_01"],
        ["create", "task_01"],
      ];
      const exits = yield* Effect.forEach(forms, (argv) =>
        output.run(["board", "tasks", ...argv]),
      );
      assert.deepEqual(
        exits,
        forms.map(() => 64),
      );
      const stderr = (yield* Ref.get(output.stderr)).join("");
      assert.match(
        stderr,
        /Give one of --for <agent-id>, --person <principal-id> or --pool\./u,
      );
      assert.match(
        stderr,
        /Name the tasks it needs, or --none for no task, not both\./u,
      );
      assert.match(
        stderr,
        /A thread keeps its path, text and labels: give its id, or --path and --text for a new task, not both\./u,
      );
      assert.deepEqual(yield* Ref.get(output.requests), []);
    }),
  ));

void test("board tasks assign, create <thread-id> and needs name the reason of a refusal in JSON", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const show = "Next: maia board tasks show task_01";
      const cases = [
        {
          argv: ["assign", "task_01", "--for", agent, ...revised],
          code: "board_state_conflict",
          exit: 70,
          hint: `Reason: board_state_conflict. ${show}`,
        },
        {
          argv: ["needs", "task_01", "task_02", ...revised],
          code: "board_needs_invalid",
          exit: 70,
          hint: `Reason: board_needs_invalid. ${show}`,
        },
        {
          argv: ["create", "task_01", "--workspace", "workspace_01"],
          code: "board_state_conflict",
          exit: 70,
          hint: `Reason: board_state_conflict. ${show}`,
        },
        {
          argv: ["assign", "task_01", "--pool", ...revised],
          code: "role_denied",
          exit: 77,
          hint: "Reason: role_denied. Next: maia context show",
        },
        {
          argv: ["assign", "task_01", "--for", agent, ...revised],
          code: "resource_not_found",
          exit: 66,
          hint: "Reason: resource_not_found. Next: maia board tasks show task_01, or maia agents list --project <project-id>",
        },
        {
          argv: ["create", "task_01", "--workspace", "workspace_01"],
          code: "resource_not_found",
          exit: 66,
          hint: "Reason: resource_not_found. Next: maia board read <path> --workspace workspace_01",
        },
        {
          argv: ["needs", "task_01", "task_02", ...revised],
          code: "resource_not_found",
          exit: 66,
          hint: "Reason: resource_not_found.",
        },
      ];
      const failures = yield* Effect.forEach(cases, ({ argv, code }) =>
        Effect.gen(function* () {
          const output = yield* fixture(refusalOf(code));
          const exit = yield* output.run(["--json", "board", "tasks", ...argv]);
          return {
            exit,
            stderr: JSON.parse((yield* Ref.get(output.stderr)).join("")),
          };
        }),
      );
      assert.deepEqual(
        failures,
        cases.map(({ code, exit, hint }) => ({
          exit,
          stderr: { error: refusalOf(code).error, hint, ok: false },
        })),
      );
    }),
  ));

/** The words a person types after `maia` in an example, a quoted word kept whole. */
const wordsOf = (example: string): readonly string[] =>
  (example.replace(/^maia /u, "").match(/'[^']*'|\S+/gu) ?? []).map((word) =>
    word.replace(/^'(.*)'$/u, "$1"),
  );

const boardLeaves = treeNodes().filter(
  (node) => node.path[0] === "board" && node.forms.length > 0,
);

/** What a leaf's example reads from standard input; every other leaf reads a claim token. */
const EXAMPLE_STDIN: ReadonlyMap<string, string> = new Map([
  [
    "board tasks plan",
    JSON.stringify({
      tasks: [{ key: "build", path: "dev", text: "Build it." }],
    }),
  ],
]);

void test("every board leaf's help example is valid usage that reaches the Node", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      // A node can hold two forms (`tasks create` takes a text or a thread); its example stands for the first.
      assert.equal(
        boardLeaves.flatMap((leaf) => leaf.forms).length,
        BOARD_TREE.leaves.length,
      );
      const failures = yield* Effect.forEach(boardLeaves, (leaf) =>
        Effect.gen(function* () {
          const output = yield* fixture(
            refusalOf("resource_not_found"),
            EXAMPLE_STDIN.get(leaf.path.join(" ")),
          );
          const example = leafExample(leaf) ?? "";
          const exit = yield* output.run(wordsOf(example));
          const sent = (yield* Ref.get(output.requests)).length;
          return exit === 64 || sent !== 1
            ? [
                `${example}: exit ${String(exit)}, ${String(sent)} sent, ${(yield* Ref.get(output.stderr)).join("")}`,
              ]
            : [];
        }),
      );
      assert.deepEqual(failures.flat(), []);
    }),
  ));

const REVISION_LEAVES = [
  ["claim", "task_01"],
  ["renew", "task_01", "--claim-token-stdin"],
  ["release", "task_01", "--claim-token-stdin"],
  ["complete", "task_01", "--claim-token-stdin"],
  ["fail", "task_01", "--claim-token-stdin", "--reason", "Broke."],
  ["cancel", "task_01"],
  ["reopen", "task_01"],
] as const;

void test("board tasks refuses --expected-revision 0 with its own message before any request or token read", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const seen = yield* Effect.forEach(REVISION_LEAVES, (leaf) =>
        Effect.gen(function* () {
          const output = yield* fixture({ ok: true, result: {} });
          const exit = yield* output.run([
            "board",
            "tasks",
            ...leaf,
            "--expected-revision",
            "0",
          ]);
          return [
            exit,
            (yield* Ref.get(output.stderr)).join("").split("\n")[0],
            (yield* Ref.get(output.requests)).length,
            (yield* Ref.get(output.stdin)).length,
          ] as const;
        }),
      );
      assert.deepEqual(
        seen,
        REVISION_LEAVES.map(() => [
          64,
          "maia: Option '--expected-revision' must be a positive signed 64-bit integer.",
          0,
          0,
        ]),
      );
    }),
  ));

void test("board tasks claim gives every malformed revision one message and refuses a revision on the path form", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const cases = [
        [["claim", "task_01", "--expected-revision", "abc"], "positive"],
        [["claim", "task_01", "--expected-revision", "00"], "positive"],
        [
          [
            "claim",
            "--workspace",
            "workspace_1",
            "--path",
            "dev",
            "--expected-revision",
            "7",
          ],
          "path",
        ],
      ] as const;
      const seen = yield* Effect.forEach(cases, ([leaf]) =>
        Effect.gen(function* () {
          const output = yield* fixture({ ok: true, result: {} });
          const exit = yield* output.run(["board", "tasks", ...leaf]);
          return [
            exit,
            (yield* Ref.get(output.stderr)).join("").split("\n")[0],
            (yield* Ref.get(output.requests)).length,
          ] as const;
        }),
      );
      assert.deepEqual(
        seen,
        cases.map(([, kind]) => [
          64,
          kind === "positive"
            ? "maia: Option '--expected-revision' must be a positive signed 64-bit integer."
            : "maia: Option '--expected-revision' goes with a task id; the next ready task under a path is claimed at its current revision.",
          0,
        ]),
      );
    }),
  ));
