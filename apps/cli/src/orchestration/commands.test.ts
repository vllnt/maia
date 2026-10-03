import assert from "node:assert/strict";
import test from "node:test";

import type {
  OrchestrationInboxAckResult,
  OrchestrationInboxCheckResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { readBoundedStdin } from "../command-line/index.js";
import type { CliDependencies, CliIo } from "../index.js";
import { makeTestCli, unexpected } from "../testing/cli.js";

const makeDependencies = (
  overrides: Partial<CliDependencies> = {},
): CliDependencies => ({
  acknowledgeRunDelivery: unexpected,
  acquireTerminalController: unexpected,
  attachWorkspaceRepository: unexpected,
  cancelRunQuestion: unexpected,
  checkRunInbox: unexpected,
  closeTerminal: unexpected,
  createRun: unexpected,
  createSession: unexpected,
  createTerminal: unexpected,
  getReceipt: unexpected,
  interruptTurn: unexpected,
  listProjectContext: unexpected,
  listProjects: unexpected,
  listReceipts: unexpected,
  listRuns: unexpected,
  listSessionEvents: unexpected,
  listSessions: unexpected,
  listTasks: unexpected,
  listTerminalEvents: unexpected,
  listTerminals: unexpected,
  listWorkspaces: unexpected,
  openRunQuestion: unexpected,
  readStatus: unexpected,
  readTerminal: unexpected,
  recordProjectContext: unexpected,
  registerProject: unexpected,
  releaseTerminalController: unexpected,
  replyRunQuestion: unexpected,
  requestTerminalController: unexpected,
  resizeTerminal: unexpected,
  sendTurn: unexpected,
  settleRunDispatchTerminal: unexpected,
  showCurrentContext: unexpected,
  showDispatch: unexpected,
  showProject: unexpected,
  showProjectContext: unexpected,
  showRun: unexpected,
  showSession: unexpected,
  showTask: unexpected,
  showTerminal: unexpected,
  showTerminalControllerRequest: unexpected,
  showTurn: unexpected,
  showWorkspace: unexpected,
  signalTerminal: unexpected,
  startSession: unexpected,
  writeTerminalInput: unexpected,
  ...overrides,
});

const captureIo = (stdin?: CliIo["stdin"]) => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    ...(stdin === undefined ? {} : { stdin }),
    stdout: (text) => stdout.push(text),
  };
  return { io, stderr, stdout };
};

const asyncInput = (bytes: Uint8Array) => Stream.make(bytes);

const withoutOption = (values: readonly string[], option: string) => {
  const index = values.indexOf(option);
  return index < 0
    ? values
    : [...values.slice(0, index), ...values.slice(index + 2)];
};

const withOptionValue = (
  values: readonly string[],
  option: string,
  replacement: string,
) =>
  values.map((value, index) =>
    values[index - 1] === option ? replacement : value,
  );

void test("preserves exact graph stdin overflow and invalid UTF-8 errors", async () => {
  const oversized = captureIo((request) =>
    readBoundedStdin(asyncInput(new Uint8Array(64 * 1024 + 1)), request),
  );
  const cli = makeTestCli(makeDependencies());
  assert.equal(
    await cli(
      [
        "--json",
        "run",
        "create",
        "--workspace",
        "workspace_01",
        "--terminal",
        "terminal_01",
        "--graph-stdin",
      ],
      "0.0.0",
      oversized.io,
    ),
    64,
  );
  assert.match(oversized.stderr.join(""), /bounded orchestration graph limit/u);
  assert.doesNotMatch(oversized.stderr.join(""), /valid JSON graph/u);

  const invalidUtf8 = captureIo((request) =>
    readBoundedStdin(asyncInput(Uint8Array.from([195, 40])), request),
  );
  assert.equal(
    await cli(
      [
        "--json",
        "run",
        "create",
        "--workspace",
        "workspace_01",
        "--terminal",
        "terminal_01",
        "--graph-stdin",
      ],
      "0.0.0",
      invalidUtf8.io,
    ),
    64,
  );
  assert.match(invalidUtf8.stderr.join(""), /valid UTF-8/u);
  assert.doesNotMatch(invalidUtf8.stderr.join(""), /valid JSON graph/u);
});

const listedRun = {
  coordinator: { actorId: "actor_local_user" as const, epoch: 1 as const },
  createdAt: "2026-08-11T20:00:00.000Z",
  dispatchTaskId: "task_dispatch",
  id: "run_01",
  revision: "1",
  rootTaskId: "task_root",
  schemaVersion: "maia.orchestration/v1",
  state: "active" as const,
  terminalId: "terminal_01",
  updatedAt: "2026-08-11T20:00:00.000Z",
  workspaceId: "workspace_01",
} as const;

const wrapLegacyRunListJson = (value: {
  readonly items: readonly (typeof listedRun)[];
  readonly method: "run.list";
  readonly nextCursor?: string;
}): string =>
  `${JSON.stringify({
    ok: true,
    result: { command: "run.list", result: value },
  })}\n`;

void test("lists Runs through the compact workspace-scoped page contract", async () => {
  const captured: unknown[] = [];
  const value = {
    items: [listedRun],
    method: "run.list" as const,
    nextCursor: "2",
  };
  const cli = makeTestCli(
    makeDependencies({
      listRuns: (input) => {
        captured.push(input);
        return Effect.succeed({ ok: true, value });
      },
    }),
  );
  const { io, stderr, stdout } = captureIo();
  assert.equal(
    await cli(
      ["--json", "run", "list", "--workspace", "workspace_01", "--limit", "2"],
      "0.0.0",
      io,
    ),
    0,
  );
  assert.equal(stderr.join(""), "");
  assert.deepEqual(captured, [
    { afterCursor: "0", limit: 2, workspaceId: "workspace_01" },
  ]);
  const output = stdout.join("");
  const parsed = JSON.parse(output) as {
    readonly ok: true;
    readonly result: {
      readonly command: string;
      readonly count: number;
      readonly items: readonly Record<string, unknown>[];
      readonly nextCursor: string;
      readonly workspaceId: string;
    };
  };
  assert.deepEqual(Object.keys(parsed.result), [
    "command",
    "count",
    "items",
    "nextCursor",
    "workspaceId",
  ]);
  assert.deepEqual(Object.keys(parsed.result.items[0] ?? {}), [
    "dispatchTaskId",
    "id",
    "revision",
    "rootTaskId",
    "state",
    "terminalId",
  ]);
  assert.deepEqual(parsed.result, {
    command: "run.list",
    count: 1,
    items: [
      {
        dispatchTaskId: "task_dispatch",
        id: "run_01",
        revision: "1",
        rootTaskId: "task_root",
        state: "active",
        terminalId: "terminal_01",
      },
    ],
    nextCursor: "2",
    workspaceId: "workspace_01",
  });
  assert.doesNotMatch(
    output,
    /schemaVersion|createdAt|updatedAt|coordinator|"method"|actor_local_user|"result":\{"items"|objective|"tasks"/u,
  );
  assert.ok(
    Buffer.byteLength(output, "utf8") <
      Buffer.byteLength(wrapLegacyRunListJson(value), "utf8"),
  );
  const missing = captureIo();
  assert.equal(await cli(["--json", "run", "list"], "0.0.0", missing.io), 64);
  assert.match(missing.stderr.join(""), /--workspace/u);
});

void test("prints compact Run list JSON and human TSV without a protocol dump", async () => {
  const value = {
    items: [listedRun],
    method: "run.list" as const,
    nextCursor: "2",
  };
  const cli = makeTestCli(
    makeDependencies({
      listRuns: () => Effect.succeed({ ok: true, value }),
    }),
  );
  const human = captureIo();
  assert.equal(
    await cli(
      ["run", "list", "--workspace", "workspace_01"],
      "0.0.0",
      human.io,
    ),
    0,
  );
  assert.equal(
    human.stdout.join(""),
    [
      "RUN     STATE   REVISION  TERMINAL     ROOT TASK  DISPATCH TASK",
      "run_01  active  1         terminal_01  task_root  task_dispatch",
      "next: --after 2",
      "",
    ].join("\n"),
  );
  const empty = captureIo();
  const emptyCli = makeTestCli(
    makeDependencies({
      listRuns: () =>
        Effect.succeed({
          ok: true,
          value: { items: [], method: "run.list" as const },
        }),
    }),
  );
  assert.equal(
    await emptyCli(
      ["--json", "run", "list", "--workspace", "workspace_01"],
      "0.0.0",
      empty.io,
    ),
    0,
  );
  const emptyOutput = empty.stdout.join("");
  assert.equal(Buffer.byteLength(emptyOutput, "utf8") <= 512, true);
  assert.deepEqual(JSON.parse(emptyOutput), {
    ok: true,
    result: {
      command: "run.list",
      count: 0,
      items: [],
      workspaceId: "workspace_01",
    },
  });
  const emptyHuman = captureIo();
  assert.equal(
    await emptyCli(
      ["run", "list", "--workspace", "workspace_01"],
      "0.0.0",
      emptyHuman.io,
    ),
    0,
  );
  assert.equal(emptyHuman.stdout.join(""), "No runs.\n");
});

void test("rejects --scope, unknown flags, and maps unknown workspace without mailbox_not_applicable", async () => {
  const cli = makeTestCli(makeDependencies());
  const usageCases = [
    [
      "--json",
      "run",
      "list",
      "--workspace",
      "workspace_01",
      "--scope",
      "current",
    ],
    ["--json", "run", "list", "--workspace", "workspace_01", "--run", "run_01"],
    [
      "--json",
      "run",
      "list",
      "--workspace",
      "workspace_01",
      "--session-id",
      "session_01",
    ],
    ["--json", "run", "list"],
  ] as const;
  await Promise.all(
    usageCases.map(async (arguments_) => {
      const capture = captureIo();
      assert.equal(await cli([...arguments_], "0.0.0", capture.io), 64);
      assert.doesNotMatch(capture.stderr.join(""), /mailbox_not_applicable/u);
    }),
  );
  const missing = captureIo();
  const missingCli = makeTestCli(
    makeDependencies({
      listRuns: () =>
        Effect.succeed({
          error: {
            code: "resource_not_found",
            message: "The Workspace was not found.",
            retryable: false,
          },
          ok: false,
        }),
    }),
  );
  assert.equal(
    await missingCli(
      ["--json", "run", "list", "--workspace", "workspace_missing"],
      "0.0.0",
      missing.io,
    ),
    66,
  );
  assert.deepEqual(JSON.parse(missing.stderr.join("")), {
    error: {
      code: "resource_not_found",
      message: "The Workspace was not found.",
      retryable: false,
    },
    ok: false,
  });
  assert.doesNotMatch(missing.stderr.join(""), /mailbox_not_applicable/u);
});

const listedTask = {
  clientKey: "root",
  createdAt: "2026-08-11T20:00:00.000Z",
  dependencyTaskIds: ["task_leaf"],
  id: "task_root",
  revision: "1",
  runId: "run_01",
  schemaVersion: "maia.orchestration/v1" as const,
  state: "pending" as const,
  updatedAt: "2026-08-11T20:00:00.000Z",
  workspaceId: "workspace_01",
};

const wrapLegacyTaskListJson = (value: {
  readonly items: readonly (typeof listedTask)[];
  readonly method: "run.task.list";
  readonly nextCursor?: string;
  readonly runId: string;
}): string =>
  `${JSON.stringify({
    ok: true,
    result: { command: "run.task.list", result: value },
  })}\n`;

void test("prints a compact deterministic empty Task list JSON projection", async () => {
  const captured: unknown[] = [];
  const value = {
    items: [] as const,
    method: "run.task.list" as const,
    runId: "run_01",
  };
  const cli = makeTestCli(
    makeDependencies({
      listTasks: (input) => {
        captured.push(input);
        return Effect.succeed({ ok: true, value });
      },
    }),
  );
  const capture = captureIo();
  assert.equal(
    await cli(
      ["--json", "run", "task", "list", "--run", "run_01"],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  const output = capture.stdout.join("");
  const parsed = JSON.parse(output) as {
    readonly ok: true;
    readonly result: Record<string, unknown>;
  };
  assert.equal(Buffer.byteLength(output, "utf8") <= 512, true);
  assert.ok(
    Buffer.byteLength(output, "utf8") <
      Buffer.byteLength(wrapLegacyTaskListJson(value), "utf8"),
  );
  assert.deepEqual(Object.keys(parsed.result), [
    "command",
    "count",
    "items",
    "runId",
  ]);
  assert.deepEqual(parsed, {
    ok: true,
    result: {
      command: "run.task.list",
      count: 0,
      items: [],
      runId: "run_01",
    },
  });
  assert.doesNotMatch(
    output,
    /schemaVersion|objective|createdAt|updatedAt|workspaceId|socket|token|ORCA_|\/Users\/|profile/u,
  );
  assert.deepEqual(captured, [
    { afterCursor: "0", limit: 32, runId: "run_01" },
  ]);
  assert.deepEqual(capture.stderr, []);
});

void test("prints compact Task list JSON and human TSV without objectives", async () => {
  const value = {
    items: [listedTask],
    method: "run.task.list" as const,
    nextCursor: "1",
    runId: "run_01",
  };
  const cli = makeTestCli(
    makeDependencies({
      listTasks: () => Effect.succeed({ ok: true, value }),
    }),
  );
  const json = captureIo();
  assert.equal(
    await cli(
      ["--json", "run", "task", "list", "--run", "run_01", "--limit", "1"],
      "0.0.0",
      json.io,
    ),
    0,
  );
  const output = json.stdout.join("");
  assert.equal(Buffer.byteLength(output, "utf8") <= 64 * 1024, true);
  const parsed = JSON.parse(output) as {
    readonly result: {
      readonly command: string;
      readonly count: number;
      readonly items: readonly Record<string, unknown>[];
      readonly nextCursor: string;
      readonly runId: string;
    };
  };
  assert.deepEqual(Object.keys(parsed.result), [
    "command",
    "count",
    "items",
    "nextCursor",
    "runId",
  ]);
  assert.deepEqual(Object.keys(parsed.result.items[0] ?? {}), [
    "clientKey",
    "dependencyTaskIds",
    "id",
    "revision",
    "state",
  ]);
  assert.deepEqual(parsed.result, {
    command: "run.task.list",
    count: 1,
    items: [
      {
        clientKey: "root",
        dependencyTaskIds: ["task_leaf"],
        id: "task_root",
        revision: "1",
        state: "pending",
      },
    ],
    nextCursor: "1",
    runId: "run_01",
  });
  assert.doesNotMatch(output, /objective|schemaVersion|createdAt|ORCA_/u);

  const human = captureIo();
  assert.equal(
    await cli(["run", "task", "list", "--run", "run_01"], "0.0.0", human.io),
    0,
  );
  assert.equal(
    human.stdout.join(""),
    [
      "TASK       KEY   STATE    REVISION",
      "task_root  root  pending  1",
      "next: --after 1",
      "",
    ].join("\n"),
  );
  const empty = captureIo();
  const emptyCli = makeTestCli(
    makeDependencies({
      listTasks: () =>
        Effect.succeed({
          ok: true,
          value: {
            items: [],
            method: "run.task.list" as const,
            runId: "run_01",
          },
        }),
    }),
  );
  assert.equal(
    await emptyCli(
      ["run", "task", "list", "--run", "run_01"],
      "0.0.0",
      empty.io,
    ),
    0,
  );
  assert.equal(empty.stdout.join(""), "No tasks.\n");
});

const shownTask = {
  ...listedTask,
  objective: "Inspect the intermediate\tobjective\nline",
} as const;

void test("prints compact deterministic Task show JSON without a protocol wrapper", async () => {
  const captured: unknown[] = [];
  const value = {
    method: "run.task.show" as const,
    runId: "run_01",
    task: shownTask,
    taskId: "task_root",
  };
  const cli = makeTestCli(
    makeDependencies({
      showTask: (input) => {
        captured.push(input);
        return Effect.succeed({ ok: true, value });
      },
    }),
  );
  const capture = captureIo();
  assert.equal(
    await cli(
      ["--json", "run", "task", "show", "task_root", "--run", "run_01"],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  const output = capture.stdout.join("");
  const parsed = JSON.parse(output) as {
    readonly ok: true;
    readonly result: {
      readonly command: string;
      readonly task: Record<string, unknown>;
    };
  };
  assert.deepEqual(Object.keys(parsed.result), ["command", "task"]);
  assert.deepEqual(Object.keys(parsed.result.task), [
    "clientKey",
    "dependencyTaskIds",
    "id",
    "objective",
    "revision",
    "runId",
    "state",
  ]);
  assert.deepEqual(parsed, {
    ok: true,
    result: {
      command: "run.task.show",
      task: {
        clientKey: "root",
        dependencyTaskIds: ["task_leaf"],
        id: "task_root",
        objective: "Inspect the intermediate\tobjective\nline",
        revision: "1",
        runId: "run_01",
        state: "pending",
      },
    },
  });
  assert.doesNotMatch(
    output,
    /"result":\{"method"|schemaVersion|createdAt|updatedAt|workspaceId|ORCA_/u,
  );
  assert.deepEqual(captured, [{ runId: "run_01", taskId: "task_root" }]);
  assert.deepEqual(capture.stderr, []);
});

void test("prints two-line human Task show TSV and sanitizes only the objective", async () => {
  const cli = makeTestCli(
    makeDependencies({
      showTask: () =>
        Effect.succeed({
          ok: true,
          value: {
            method: "run.task.show" as const,
            runId: "run_01",
            task: shownTask,
            taskId: "task_root",
          },
        }),
    }),
  );
  const human = captureIo();
  assert.equal(
    await cli(
      ["run", "task", "show", "task_root", "--run", "run_01"],
      "0.0.0",
      human.io,
    ),
    0,
  );
  assert.equal(
    human.stdout.join(""),
    [
      "run.task.show\trun_01\ttask_root\troot\tpending\t1",
      "Inspect the intermediate�objective�line",
      "",
    ].join("\n"),
  );
});

void test("rejects --scope, --run, omitted identifiers, and unknown Task show IDs", async () => {
  const cli = makeTestCli(makeDependencies());
  const usageCases = [
    ["--json", "run", "task", "show", "--run", "run_01", "--scope", "current"],
    ["--json", "run", "task", "show", "--run", "run_01", "--run", "run_01"],
    [
      "--json",
      "run",
      "task",
      "show",
      "--run",
      "run_01",
      "--session-id",
      "session_01",
    ],
    ["--json", "run", "task", "show"],
    ["--json", "run", "task", "show", "--run", "run_01"],
  ] as const;
  await Promise.all(
    usageCases.map(async (arguments_) => {
      const capture = captureIo();
      assert.equal(await cli([...arguments_], "0.0.0", capture.io), 64);
    }),
  );
  const missing = captureIo();
  const missingCli = makeTestCli(
    makeDependencies({
      showTask: () =>
        Effect.succeed({
          error: {
            code: "resource_not_found",
            message: "The orchestration Task was not found.",
            retryable: false,
          },
          ok: false,
        }),
    }),
  );
  assert.equal(
    await missingCli(
      ["--json", "run", "task", "show", "task_missing", "--run", "run_01"],
      "0.0.0",
      missing.io,
    ),
    66,
  );
});

const shownDispatch = {
  attemptId: "attempt_01",
  createdAt: "2026-08-11T20:00:00.000Z",
  id: "dispatch_01",
  revision: "1",
  runId: "run_01",
  schemaVersion: "maia.orchestration/v1" as const,
  state: "active" as const,
  taskId: "task_leaf",
  terminalId: "terminal_01",
  updatedAt: "2026-08-11T20:00:00.000Z",
};

const shownFailedDispatch = {
  ...shownDispatch,
  failure: {
    code: "terminal_containment_unsupported" as const,
    platform: "darwin" as const,
  },
  state: "failed" as const,
};

void test("prints compact deterministic Dispatch show JSON without a protocol wrapper", async () => {
  const captured: unknown[] = [];
  const value = {
    dispatch: shownDispatch,
    method: "run.dispatch.show" as const,
    runId: "run_01",
  };
  const cli = makeTestCli(
    makeDependencies({
      showDispatch: (runId) => {
        captured.push(runId);
        return Effect.succeed({ ok: true, value });
      },
    }),
  );
  const capture = captureIo();
  assert.equal(
    await cli(
      ["--json", "run", "dispatch", "show", "--run", "run_01"],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  const output = capture.stdout.join("");
  const parsed = JSON.parse(output) as {
    readonly ok: true;
    readonly result: {
      readonly command: string;
      readonly dispatch: Record<string, unknown>;
    };
  };
  assert.deepEqual(Object.keys(parsed.result), ["command", "dispatch"]);
  assert.deepEqual(Object.keys(parsed.result.dispatch), [
    "attemptId",
    "id",
    "revision",
    "runId",
    "state",
    "taskId",
    "terminalId",
  ]);
  assert.deepEqual(parsed, {
    ok: true,
    result: {
      command: "run.dispatch.show",
      dispatch: {
        attemptId: "attempt_01",
        id: "dispatch_01",
        revision: "1",
        runId: "run_01",
        state: "active",
        taskId: "task_leaf",
        terminalId: "terminal_01",
      },
    },
  });
  assert.doesNotMatch(
    output,
    /"result":\{"method"|schemaVersion|createdAt|updatedAt|ORCA_|assigneeHandle|preamble/u,
  );
  assert.deepEqual(captured, ["run_01"]);
  assert.deepEqual(capture.stderr, []);
});

void test("includes alphabetical failure in compact JSON and a second TSV line", async () => {
  const value = {
    dispatch: shownFailedDispatch,
    method: "run.dispatch.show" as const,
    runId: "run_01",
  };
  const cli = makeTestCli(
    makeDependencies({
      showDispatch: () => Effect.succeed({ ok: true, value }),
    }),
  );
  const json = captureIo();
  assert.equal(
    await cli(
      ["--json", "run", "dispatch", "show", "--run", "run_01"],
      "0.0.0",
      json.io,
    ),
    0,
  );
  const parsed = JSON.parse(json.stdout.join("")) as {
    readonly result: { readonly dispatch: Record<string, unknown> };
  };
  assert.deepEqual(Object.keys(parsed.result.dispatch), [
    "attemptId",
    "failure",
    "id",
    "revision",
    "runId",
    "state",
    "taskId",
    "terminalId",
  ]);
  assert.deepEqual(parsed.result.dispatch.failure, {
    code: "terminal_containment_unsupported",
    platform: "darwin",
  });
  const human = captureIo();
  assert.equal(
    await cli(
      ["run", "dispatch", "show", "--run", "run_01"],
      "0.0.0",
      human.io,
    ),
    0,
  );
  assert.equal(
    human.stdout.join(""),
    [
      "run.dispatch.show\trun_01\tdispatch_01\ttask_leaf\tfailed\t1",
      "terminal_containment_unsupported\tdarwin",
      "",
    ].join("\n"),
  );
});

void test("prints one-line human Dispatch show TSV without sanitizing enums", async () => {
  const cli = makeTestCli(
    makeDependencies({
      showDispatch: () =>
        Effect.succeed({
          ok: true,
          value: {
            dispatch: shownDispatch,
            method: "run.dispatch.show" as const,
            runId: "run_01",
          },
        }),
    }),
  );
  const human = captureIo();
  assert.equal(
    await cli(
      ["run", "dispatch", "show", "--run", "run_01"],
      "0.0.0",
      human.io,
    ),
    0,
  );
  assert.equal(
    human.stdout.join(""),
    "run.dispatch.show\trun_01\tdispatch_01\ttask_leaf\tactive\t1\n",
  );
});

void test("rejects --scope, --run, --from, --task, --preamble, omitted run-id, and unknown Dispatch show IDs", async () => {
  const cli = makeTestCli(makeDependencies());
  const usageCases = [
    [
      "--json",
      "run",
      "dispatch",
      "show",
      "--run",
      "run_01",
      "--scope",
      "current",
    ],
    ["--json", "run", "dispatch", "show", "--run", "run_01", "--run", "run_01"],
    [
      "--json",
      "run",
      "dispatch",
      "show",
      "--run",
      "run_01",
      "--from",
      "term_host",
    ],
    [
      "--json",
      "run",
      "dispatch",
      "show",
      "--run",
      "run_01",
      "--task",
      "task_leaf",
    ],
    [
      "--json",
      "run",
      "dispatch",
      "show",
      "--run",
      "run_01",
      "--preamble",
      "injected",
    ],
    ["--json", "run", "dispatch", "show"],
  ] as const;
  await Promise.all(
    usageCases.map(async (arguments_) => {
      const capture = captureIo();
      assert.equal(await cli([...arguments_], "0.0.0", capture.io), 64);
    }),
  );
  const missing = captureIo();
  const missingCli = makeTestCli(
    makeDependencies({
      showDispatch: () =>
        Effect.succeed({
          error: {
            code: "resource_not_found",
            message: "The orchestration Dispatch was not found.",
            retryable: false,
          },
          ok: false,
        }),
    }),
  );
  assert.equal(
    await missingCli(
      ["--json", "run", "dispatch", "show", "--run", "run_missing"],
      "0.0.0",
      missing.io,
    ),
    66,
  );
});

void test("rejects --scope, --run, omitted run-id, and limit 33 on Task list", async () => {
  const cli = makeTestCli(makeDependencies());
  const cases = [
    ["--json", "run", "task", "list", "--run", "run_01", "--scope", "current"],
    ["--json", "run", "task", "list", "--run", "run_01", "--run", "run_01"],
    [
      "--json",
      "run",
      "task",
      "list",
      "--run",
      "run_01",
      "--session-id",
      "session_01",
    ],
    ["--json", "run", "task", "list"],
    ["--json", "run", "task", "list", "--run", "run_01", "--limit", "33"],
  ] as const;
  await Promise.all(
    cases.map(async (arguments_) => {
      const capture = captureIo();
      assert.equal(await cli([...arguments_], "0.0.0", capture.io), 64);
    }),
  );
});

void test("rejects irrelevant options and never admits Question body or answer through argv", async () => {
  const cli = makeTestCli(makeDependencies());
  const cases = [
    [
      "run",
      "question",
      "open",
      "--run",
      "run_01",
      "--dispatch",
      "dispatch_01",
      "--expected-question-revision",
      "1",
    ],
    [
      "run",
      "question",
      "reply",
      "question_01",
      "--run",
      "run_01",
      "--dispatch",
      "dispatch_01",
      "--subject",
      "not-allowed",
    ],
    [
      "run",
      "dispatch",
      "settle-terminal",
      "dispatch_01",
      "--run",
      "run_01",
      "--expected-question-revision",
      "1",
    ],
    [
      "run",
      "question",
      "open",
      "--run",
      "run_01",
      "--dispatch",
      "dispatch_01",
      "--body",
      "must-not-enter-argv",
    ],
  ] as const;
  await Promise.all(
    cases.map(async (arguments_) => {
      const capture = captureIo();
      assert.equal(await cli(arguments_, "0.0.0", capture.io), 64);
      assert.match(capture.stderr.join(""), /unknown option/u);
    }),
  );
});

void test("reads coordinator Question body from bounded stdin without a caller-selected sender", async () => {
  let observed: Parameters<CliDependencies["openRunQuestion"]>[0] | undefined;
  const cli = makeTestCli(
    makeDependencies({
      openRunQuestion: (input) => {
        observed = input;
        return Effect.succeed({
          error: {
            code: "node_unavailable",
            message: "stop after parsing",
            retryable: true,
          },
          ok: false,
        });
      },
    }),
  );
  const capture = captureIo(() => Effect.succeed("private body"));
  const arguments_ = [
    "run",
    "question",
    "open",
    "--run",
    "run_01",
    "--dispatch",
    "dispatch_01",
    "--subject",
    "Choice needed",
    "--body-stdin",
    "--expected-run-revision",
    "1",
    "--expected-dispatch-revision",
    "1",
    "--coordinator-epoch",
    "1",
  ];
  await cli(arguments_, "0.0.0", capture.io);
  assert.equal(observed?.body, "private body");
  assert.equal("sender" in (observed ?? {}), false);
  assert.equal(arguments_.includes("private body"), false);
});

void test("validates all Question metadata before reading private stdin", async () => {
  let stdinCalls = 0;
  const cli = makeTestCli(makeDependencies());
  const input = captureIo(() =>
    Effect.sync(() => {
      stdinCalls += 1;
      return "must remain unread";
    }),
  );
  const validOpen = [
    "run",
    "question",
    "open",
    "--run",
    "run_01",
    "--dispatch",
    "dispatch_01",
    "--subject",
    "Choice needed",
    "--body-stdin",
    "--expected-run-revision",
    "1",
    "--expected-dispatch-revision",
    "1",
    "--coordinator-epoch",
    "1",
  ] as const;
  const validReply = [
    "run",
    "question",
    "reply",
    "question_01",
    "--run",
    "run_01",
    "--dispatch",
    "dispatch_01",
    "--answer-stdin",
    "--expected-question-revision",
    "1",
    "--expected-run-revision",
    "1",
    "--expected-dispatch-revision",
    "1",
    "--coordinator-epoch",
    "1",
  ] as const;
  const invalid = [
    withoutOption(validOpen, "--subject"),
    withOptionValue(validOpen, "--subject", ""),
    withoutOption(validOpen, "--coordinator-epoch"),
    withoutOption(validOpen, "--expected-run-revision"),
    withOptionValue(validOpen, "--coordinator-epoch", "2"),
    withoutOption(validReply, "--expected-question-revision"),
    withoutOption(validReply, "--expected-dispatch-revision"),
    withOptionValue(validReply, "--expected-run-revision", "-1"),
  ];
  await Promise.all(
    invalid.map(async (arguments_) => {
      assert.equal(await cli(arguments_, "0.0.0", input.io), 64);
    }),
  );
  assert.equal(stdinCalls, 0);
});

const recordedAt = "2026-08-11T20:00:00.000Z";
const digest = "0".repeat(64);

const mailbox = {
  contentBytes: "42",
  createdAt: recordedAt,
  deliveryCount: "3",
  headSequence: "3",
  id: "mailbox_dispatch",
  owner: { id: "dispatch_01", kind: "dispatch" as const },
  revision: "1",
  runId: "run_01",
  schemaVersion: "maia.orchestration/v1" as const,
  updatedAt: recordedAt,
};

const messageBase = {
  body: "Dispatch work",
  createdAt: recordedAt,
  digest,
  id: "message_01",
  recipient: { id: "dispatch_01", kind: "dispatch" as const },
  runId: "run_01",
  schemaVersion: "maia.orchestration-message/v1" as const,
  sender: {
    actorId: "actor_local_user" as const,
    kind: "run-coordinator" as const,
    runId: "run_01",
  },
  subject: "Work",
};

const pendingDelivery = (
  id: string,
  type: OrchestrationInboxCheckResult["items"][number]["message"]["type"],
  extras: {
    readonly body?: string;
    readonly mailboxId?: string;
    readonly recipientId?: string;
    readonly recipientKind?: "dispatch" | "run";
    readonly sequence?: string;
    readonly subject?: string;
  } = {},
): OrchestrationInboxCheckResult["items"][number] => {
  const mailboxId = extras.mailboxId ?? mailbox.id;
  const recipient = {
    id: extras.recipientId ?? mailbox.owner.id,
    kind: extras.recipientKind ?? "dispatch",
  } as const;
  const shared = {
    ...messageBase,
    body: extras.body ?? messageBase.body,
    id: `message_${id}`,
    subject: extras.subject ?? messageBase.subject,
  };
  const message =
    ((): OrchestrationInboxCheckResult["items"][number]["message"] => {
      switch (type) {
        case "dispatch":
          return {
            ...shared,
            recipient: { id: recipient.id, kind: "dispatch" },
            type,
          };
        case "dispatch-settled":
          return {
            ...shared,
            recipient: { id: recipient.id, kind: "run" },
            type,
          };
        case "question":
          return {
            ...shared,
            questionId: "question_01",
            recipient: { id: recipient.id, kind: "run" },
            type,
          };
        case "reply":
          return {
            ...shared,
            questionId: "question_01",
            recipient: { id: recipient.id, kind: "dispatch" },
            type,
          };
      }
    })();
  return {
    attemptCount: 1,
    createdAt: recordedAt,
    firstDeliveredAt: recordedAt,
    id,
    lastDeliveredAt: recordedAt,
    mailboxId,
    message,
    sequence: extras.sequence ?? "1",
    state: "pending",
  };
};

const inboxCheckResult = (
  items: OrchestrationInboxCheckResult["items"] = [],
  ownerMailbox: OrchestrationInboxCheckResult["mailbox"] = mailbox,
): OrchestrationInboxCheckResult => ({
  items,
  mailbox: ownerMailbox,
  method: "run.inbox.check",
});

const inboxCheckArguments = [
  "--json",
  "run",
  "inbox",
  "check",
  "--run",
  "run_01",
  "--owner",
  "dispatch",
  "--owner-id",
  "dispatch_01",
  "--coordinator-epoch",
  "1",
] as const;

const compactInboxKeys = [
  "command",
  "count",
  "items",
  "mailboxId",
  "mailboxRevision",
  "owner",
  "runId",
] as const;

const compactItemKeys = [
  "body",
  "deliveryId",
  "mailboxId",
  "sequence",
  "subject",
  "type",
] as const;

const wrapLegacyInboxJson = (value: OrchestrationInboxCheckResult): string =>
  `${JSON.stringify({
    ok: true,
    result: { command: "run.inbox.check", result: value },
  })}\n`;

void test("prints a compact deterministic empty inbox check JSON projection", async () => {
  const value = inboxCheckResult();
  const captured: unknown[] = [];
  const cli = makeTestCli(
    makeDependencies({
      checkRunInbox: (input) => {
        captured.push(input);
        return Effect.succeed({ ok: true, value });
      },
    }),
  );
  const capture = captureIo();
  assert.equal(await cli([...inboxCheckArguments], "0.0.0", capture.io), 0);
  const output = capture.stdout.join("");
  const parsed = JSON.parse(output) as {
    readonly ok: true;
    readonly result: Record<string, unknown>;
  };
  assert.equal(Buffer.byteLength(output, "utf8") <= 512, true);
  assert.ok(
    Buffer.byteLength(output, "utf8") <=
      Math.floor(Buffer.byteLength(wrapLegacyInboxJson(value), "utf8") * 0.75),
  );
  assert.deepEqual(Object.keys(parsed.result), [...compactInboxKeys]);
  assert.deepEqual(parsed, {
    ok: true,
    result: {
      command: "run.inbox.check",
      count: 0,
      items: [],
      mailboxId: "mailbox_dispatch",
      mailboxRevision: "1",
      owner: { id: "dispatch_01", kind: "dispatch" },
      runId: "run_01",
    },
  });
  assert.doesNotMatch(
    output,
    /schemaVersion|method|contentBytes|deliveryCount|headSequence|createdAt|updatedAt|attemptCount|firstDeliveredAt|lastDeliveredAt|digest|socket|token|ORCA_|\/Users\/|profile/u,
  );
  assert.equal("mailboxId" in parsed.result, true);
  assert.deepEqual(captured, [
    {
      coordinatorEpoch: 1,
      limit: 8,
      owner: { id: "dispatch_01", kind: "dispatch" },
      runId: "run_01",
    },
  ]);
  assert.deepEqual(capture.stderr, []);
});

void test("retains body and delivery order for all four inbox types", async () => {
  const items = [
    pendingDelivery("delivery_dispatch", "dispatch", { sequence: "1" }),
    pendingDelivery("delivery_question", "question", {
      body: "Choose a path",
      mailboxId: "mailbox_run",
      recipientId: "run_01",
      recipientKind: "run",
      sequence: "2",
      subject: "Decision",
    }),
    pendingDelivery("delivery_reply", "reply", {
      body: "Use the bounded path",
      sequence: "3",
      subject: "Answer",
    }),
    pendingDelivery("delivery_settled", "dispatch-settled", {
      body: "Dispatch settled",
      mailboxId: "mailbox_run",
      recipientId: "run_01",
      recipientKind: "run",
      sequence: "4",
      subject: "Settled",
    }),
  ] as const;
  const value = inboxCheckResult([...items]);
  const cli = makeTestCli(
    makeDependencies({
      checkRunInbox: () => Effect.succeed({ ok: true, value }),
    }),
  );
  const capture = captureIo();
  assert.equal(await cli([...inboxCheckArguments], "0.0.0", capture.io), 0);
  const output = capture.stdout.join("");
  assert.equal(Buffer.byteLength(output, "utf8") <= 64 * 1024, true);
  assert.ok(
    Buffer.byteLength(output, "utf8") <=
      Math.floor(Buffer.byteLength(wrapLegacyInboxJson(value), "utf8") * 0.75),
  );
  const parsed = JSON.parse(output) as {
    readonly result: {
      readonly count: number;
      readonly items: readonly Record<string, unknown>[];
    };
  };
  assert.equal(parsed.result.count, 4);
  assert.deepEqual(
    parsed.result.items.map((item) => Object.keys(item)),
    items.map(() => [...compactItemKeys]),
  );
  assert.deepEqual(parsed.result.items, [
    {
      body: "Dispatch work",
      deliveryId: "delivery_dispatch",
      mailboxId: "mailbox_dispatch",
      sequence: "1",
      subject: "Work",
      type: "dispatch",
    },
    {
      body: "Choose a path",
      deliveryId: "delivery_question",
      mailboxId: "mailbox_run",
      sequence: "2",
      subject: "Decision",
      type: "question",
    },
    {
      body: "Use the bounded path",
      deliveryId: "delivery_reply",
      mailboxId: "mailbox_dispatch",
      sequence: "3",
      subject: "Answer",
      type: "reply",
    },
    {
      body: "Dispatch settled",
      deliveryId: "delivery_settled",
      mailboxId: "mailbox_run",
      sequence: "4",
      subject: "Settled",
      type: "dispatch-settled",
    },
  ]);
  assert.doesNotMatch(
    output,
    /schemaVersion|method|contentBytes|deliveryCount|headSequence|attemptCount|digest/u,
  );
});

void test("prints human TSV header and one stable line per delivery", async () => {
  const cli = makeTestCli(
    makeDependencies({
      checkRunInbox: () =>
        Effect.succeed({
          ok: true,
          value: inboxCheckResult([
            pendingDelivery("delivery_dispatch", "dispatch"),
            pendingDelivery("delivery_reply", "reply", {
              sequence: "2",
              subject: "Answer",
            }),
          ]),
        }),
    }),
  );
  const capture = captureIo();
  assert.equal(
    await cli(
      [
        "run",
        "inbox",
        "check",
        "--run",
        "run_01",
        "--owner",
        "dispatch",
        "--owner-id",
        "dispatch_01",
        "--coordinator-epoch",
        "1",
      ],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.equal(
    capture.stdout.join(""),
    [
      "run.inbox.check\trun_01\tdispatch\tdispatch_01\t2\t1",
      "delivery_dispatch\t1\tdispatch\tWork",
      "delivery_reply\t2\treply\tAnswer",
      "",
    ].join("\n"),
  );
  assert.doesNotMatch(capture.stdout.join(""), /\{|schemaVersion|method/u);
  const empty = captureIo();
  const emptyCli = makeTestCli(
    makeDependencies({
      checkRunInbox: () =>
        Effect.succeed({ ok: true, value: inboxCheckResult() }),
    }),
  );
  assert.equal(
    await emptyCli(
      [
        "run",
        "inbox",
        "check",
        "--run",
        "run_01",
        "--owner",
        "dispatch",
        "--owner-id",
        "dispatch_01",
        "--coordinator-epoch",
        "1",
      ],
      "0.0.0",
      empty.io,
    ),
    0,
  );
  assert.equal(
    empty.stdout.join(""),
    "run.inbox.check\trun_01\tdispatch\tdispatch_01\t0\t1\n",
  );
});

void test("sanitizes only the human TSV inbox subject while keeping JSON lossless", async () => {
  const hostileSubject = `hello\tworld\nmore\r${String.fromCodePoint(27)}]0;owned${String.fromCodePoint(7)}\nforged${String.fromCodePoint(127)}${String.fromCodePoint(159)}${String.fromCodePoint(8232)}${String.fromCodePoint(8233)}x`;
  const hostileBody = "Dispatch\twork\nmore";
  const humanArguments = [
    "run",
    "inbox",
    "check",
    "--run",
    "run_01",
    "--owner",
    "dispatch",
    "--owner-id",
    "dispatch_01",
    "--coordinator-epoch",
    "1",
  ] as const;
  const hostileCli = makeTestCli(
    makeDependencies({
      checkRunInbox: () =>
        Effect.succeed({
          ok: true,
          value: inboxCheckResult([
            pendingDelivery("delivery_dispatch", "dispatch", {
              body: hostileBody,
              subject: hostileSubject,
            }),
          ]),
        }),
    }),
  );
  const human = captureIo();
  assert.equal(await hostileCli([...humanArguments], "0.0.0", human.io), 0);
  const humanOutput = human.stdout.join("");
  const humanLines = humanOutput.split("\n");
  assert.equal(humanLines.length, 3);
  assert.equal(humanLines[2], "");
  assert.equal(
    humanLines[0],
    "run.inbox.check\trun_01\tdispatch\tdispatch_01\t1\t1",
  );
  const itemColumns = (humanLines[1] ?? "").split("\t");
  assert.equal(itemColumns.length, 4);
  assert.deepEqual(itemColumns.slice(0, 3), [
    "delivery_dispatch",
    "1",
    "dispatch",
  ]);
  assert.equal(itemColumns[3]?.includes("�"), true);
  assert.equal(humanOutput.includes("\tworld"), false);
  assert.equal(humanOutput.includes("\nforged"), false);
  assert.equal(humanOutput.includes("\r"), false);
  assert.equal(humanOutput.includes(String.fromCodePoint(27)), false);
  assert.equal(humanOutput.includes(String.fromCodePoint(7)), false);
  assert.equal(humanOutput.includes(String.fromCodePoint(127)), false);
  assert.equal(humanOutput.includes(String.fromCodePoint(159)), false);
  assert.equal(humanOutput.includes(String.fromCodePoint(8232)), false);
  assert.equal(humanOutput.includes(String.fromCodePoint(8233)), false);

  const json = captureIo();
  assert.equal(
    await hostileCli(["--json", ...humanArguments], "0.0.0", json.io),
    0,
  );
  const parsed = JSON.parse(json.stdout.join("")) as {
    readonly result: {
      readonly items: readonly {
        readonly body: string;
        readonly subject: string;
      }[];
    };
  };
  assert.equal(parsed.result.items.length, 1);
  assert.equal(parsed.result.items[0]?.body, hostileBody);
  assert.equal(parsed.result.items[0]?.subject, hostileSubject);

  const work = captureIo();
  const workCli = makeTestCli(
    makeDependencies({
      checkRunInbox: () =>
        Effect.succeed({
          ok: true,
          value: inboxCheckResult([
            pendingDelivery("delivery_dispatch", "dispatch"),
          ]),
        }),
    }),
  );
  assert.equal(await workCli([...humanArguments], "0.0.0", work.io), 0);
  const workOutput = work.stdout.join("");
  assert.equal(
    workOutput,
    [
      "run.inbox.check\trun_01\tdispatch\tdispatch_01\t1\t1",
      "delivery_dispatch\t1\tdispatch\tWork",
      "",
    ].join("\n"),
  );
  const workSubject = (workOutput.split("\n")[1] ?? "").split("\t")[3];
  assert.equal(workSubject, "Work");
  assert.equal(Buffer.byteLength(workSubject ?? "", "utf8"), 4);
});

const inboxAckResult = (
  type: OrchestrationInboxCheckResult["items"][number]["message"]["type"] = "dispatch",
): OrchestrationInboxAckResult => {
  const pending = pendingDelivery("delivery_01", type);
  return {
    delivery: {
      ...pending,
      acknowledgedAt: recordedAt,
      acknowledgingActorId: "actor_local_user",
      state: "acknowledged",
    },
    mailbox,
    method: "run.inbox.ack",
    receipt: {
      actorId: "actor_local_user",
      aggregateRevision: mailbox.revision,
      commandId: "command_01",
      createdAt: recordedAt,
      eventCursor: "1",
      method: "run.inbox.ack",
      receiptId: "receipt_01",
      schemaVersion: 1,
      state: "succeeded",
      target: { id: mailbox.id, type: "orchestration-mailbox" },
      updatedAt: recordedAt,
    },
  };
};

const inboxAckArguments = [
  "--json",
  "run",
  "inbox",
  "ack",
  "delivery_01",
  "--run",
  "run_01",
  "--owner",
  "dispatch",
  "--owner-id",
  "dispatch_01",
  "--expected-mailbox-revision",
  "1",
  "--coordinator-epoch",
  "1",
] as const;

const wrapLegacyAckJson = (value: OrchestrationInboxAckResult): string =>
  `${JSON.stringify({
    ok: true,
    result: { command: "run.inbox.ack", result: value },
  })}\n`;

void test("prints compact deterministic inbox ack JSON without a protocol wrapper", async () => {
  const value = inboxAckResult();
  const captured: unknown[] = [];
  const cli = makeTestCli(
    makeDependencies({
      acknowledgeRunDelivery: (input) => {
        captured.push(input);
        return Effect.succeed({ ok: true, value });
      },
    }),
  );
  const capture = captureIo();
  assert.equal(await cli([...inboxAckArguments], "0.0.0", capture.io), 0);
  const output = capture.stdout.join("");
  const parsed = JSON.parse(output) as {
    readonly result: Record<string, unknown>;
  };
  assert.equal(Buffer.byteLength(output, "utf8") <= 768, true);
  assert.ok(
    Buffer.byteLength(output, "utf8") <=
      Math.floor(Buffer.byteLength(wrapLegacyAckJson(value), "utf8") * 0.75),
  );
  assert.deepEqual(Object.keys(parsed.result), [
    "command",
    "delivery",
    "mailboxId",
    "mailboxRevision",
    "owner",
    "receipt",
    "runId",
  ]);
  assert.equal("result" in parsed.result, false);
  assert.doesNotMatch(output, /"body"|schemaVersion|"method"|digest/u);
  assert.deepEqual(captured, [
    {
      coordinatorEpoch: 1,
      deliveryId: "delivery_01",
      expectedMailboxRevision: "1",
      owner: { id: "dispatch_01", kind: "dispatch" },
      runId: "run_01",
    },
  ]);
});

void test("prints compact inbox ack human TSV and keeps questionId on JSON", async () => {
  const cli = makeTestCli(
    makeDependencies({
      acknowledgeRunDelivery: () =>
        Effect.succeed({ ok: true, value: inboxAckResult("question") }),
    }),
  );
  const json = captureIo();
  assert.equal(await cli([...inboxAckArguments], "0.0.0", json.io), 0);
  const parsed = JSON.parse(json.stdout.join("")) as {
    readonly result: { readonly delivery: { readonly questionId?: string } };
  };
  assert.equal(parsed.result.delivery.questionId, "question_01");
  const human = captureIo();
  const humanArguments = [
    "run",
    "inbox",
    "ack",
    "delivery_01",
    "--run",
    "run_01",
    "--owner",
    "dispatch",
    "--owner-id",
    "dispatch_01",
    "--expected-mailbox-revision",
    "1",
    "--coordinator-epoch",
    "1",
  ];
  assert.equal(await cli(humanArguments, "0.0.0", human.io), 0);
  assert.equal(
    human.stdout.join(""),
    "run.inbox.ack\tcommand_01\trun_01\tdispatch\tdispatch_01\t1\tsucceeded\ndelivery_01\t1\tquestion\tWork\n",
  );
});

void test("rejects --scope, --run, and identity selectors on explicit inbox ack", async () => {
  const cli = makeTestCli(makeDependencies());
  const cases = [
    [...inboxAckArguments, "--scope", "current"],
    [...inboxAckArguments, "--brief"],
    [...inboxAckArguments, "--owner", "session"],
    ["--json", "run", "inbox", "ack"],
    [...inboxAckArguments.slice(0, -2), "--coordinator-epoch", "2"],
  ] as const;
  await Promise.all(
    cases.map(async (arguments_) => {
      const capture = captureIo();
      assert.equal(await cli([...arguments_], "0.0.0", capture.io), 64);
      assert.doesNotMatch(capture.stderr.join(""), /mailbox_not_applicable/u);
    }),
  );
});

void test("rejects --scope, a second --run, and identity selectors on explicit inbox check", async () => {
  const cli = makeTestCli(makeDependencies());
  const cases = [
    [...inboxCheckArguments, "--scope", "current"],
    [...inboxCheckArguments, "--run", "run_01"],
    [...inboxCheckArguments, "--session-id", "session_01"],
  ] as const;
  await Promise.all(
    cases.map(async (arguments_) => {
      const capture = captureIo();
      assert.equal(await cli([...arguments_], "0.0.0", capture.io), 64);
      assert.match(
        capture.stderr.join(""),
        /unknown option|may be used only once/u,
      );
      assert.doesNotMatch(capture.stderr.join(""), /mailbox_not_applicable/u);
    }),
  );
});

void test("maps explicit inbox check failures without inventing mailbox_not_applicable", async () => {
  const missing = captureIo();
  const missingCli = makeTestCli(
    makeDependencies({
      checkRunInbox: () =>
        Effect.succeed({
          error: {
            code: "resource_not_found",
            message: "The Run mailbox was not found.",
            retryable: false,
          },
          ok: false,
        }),
    }),
  );
  assert.equal(
    await missingCli([...inboxCheckArguments], "0.0.0", missing.io),
    66,
  );
  assert.deepEqual(JSON.parse(missing.stderr.join("")), {
    error: {
      code: "resource_not_found",
      message: "The Run mailbox was not found.",
      retryable: false,
    },
    ok: false,
  });

  const saturated = captureIo();
  const saturatedCli = makeTestCli(
    makeDependencies({
      checkRunInbox: () =>
        Effect.succeed({
          error: {
            code: "mailbox_saturated",
            message: "The mailbox is saturated.",
            retryable: true,
          },
          ok: false,
        }),
    }),
  );
  assert.equal(
    await saturatedCli([...inboxCheckArguments], "0.0.0", saturated.io),
    75,
  );
  assert.match(saturated.stderr.join(""), /mailbox_saturated/u);
  assert.doesNotMatch(saturated.stderr.join(""), /mailbox_not_applicable/u);
});

const compactAggregate = {
  attempt: {
    createdAt: recordedAt,
    id: "attempt_01",
    ordinal: 1 as const,
    revision: "1",
    runId: "run_01",
    schemaVersion: "maia.orchestration/v1" as const,
    state: "active" as const,
    taskId: "task_dispatch",
    updatedAt: recordedAt,
  },
  dispatch: {
    attemptId: "attempt_01",
    createdAt: recordedAt,
    id: "dispatch_01",
    revision: "1",
    runId: "run_01",
    schemaVersion: "maia.orchestration/v1" as const,
    state: "active" as const,
    taskId: "task_dispatch",
    terminalId: "terminal_01",
    updatedAt: recordedAt,
  },
  mailboxes: [mailbox],
  run: {
    coordinator: { actorId: "actor_local_user" as const, epoch: 1 as const },
    createdAt: recordedAt,
    dispatchTaskId: "task_dispatch",
    id: "run_01",
    revision: "1",
    rootTaskId: "task_root",
    schemaVersion: "maia.orchestration/v1" as const,
    state: "active" as const,
    terminalId: "terminal_01",
    updatedAt: recordedAt,
    workspaceId: "workspace_01",
  },
  tasks: [
    {
      clientKey: "root",
      createdAt: recordedAt,
      dependencyTaskIds: ["task_dispatch"],
      id: "task_root",
      objective: "Coordinate",
      revision: "1",
      runId: "run_01",
      schemaVersion: "maia.orchestration/v1" as const,
      state: "pending" as const,
      updatedAt: recordedAt,
      workspaceId: "workspace_01",
    },
    {
      clientKey: "dispatch",
      createdAt: recordedAt,
      dependencyTaskIds: [] as string[],
      id: "task_dispatch",
      objective: "Execute",
      revision: "1",
      runId: "run_01",
      schemaVersion: "maia.orchestration/v1" as const,
      state: "active" as const,
      updatedAt: recordedAt,
      workspaceId: "workspace_01",
    },
  ],
};

void test("wires run show through the shared compact projector", async () => {
  const { projectRunShowResult } = await import("./output/index.js");
  const value = { aggregate: compactAggregate, method: "run.show" as const };
  const cli = makeTestCli(
    makeDependencies({
      showRun: () => Effect.succeed({ ok: true, value }),
    }),
  );
  const capture = captureIo();
  assert.equal(
    await cli(["--json", "run", "show", "run_01"], "0.0.0", capture.io),
    0,
  );
  assert.equal(
    capture.stdout.join(""),
    `${JSON.stringify({ ok: true, result: projectRunShowResult(value) })}\n`,
  );
});

void test("rejects --brief, --full, --include, --scope, and --run on aggregate commands", async () => {
  const cli = makeTestCli(makeDependencies());
  const cases = [
    ["--json", "run", "show", "run_01", "--brief"],
    ["--json", "run", "show", "run_01", "--full"],
    ["--json", "run", "show", "run_01", "--include", "tasks"],
    ["--json", "run", "show", "run_01", "--scope", "current"],
    ["--json", "run", "show", "run_01", "--run", "run_01"],
    [
      "--json",
      "run",
      "create",
      "--workspace",
      "workspace_01",
      "--terminal",
      "terminal_01",
      "--graph-stdin",
      "--brief",
    ],
    [
      "--json",
      "run",
      "question",
      "cancel",
      "question_01",
      "--run",
      "run_01",
      "--dispatch",
      "dispatch_01",
      "--expected-run-revision",
      "1",
      "--expected-dispatch-revision",
      "1",
      "--expected-question-revision",
      "1",
      "--coordinator-epoch",
      "1",
      "--scope",
      "current",
    ],
    [
      "--json",
      "run",
      "dispatch",
      "settle-terminal",
      "dispatch_01",
      "--run",
      "run_01",
      "--expected-run-revision",
      "1",
      "--expected-dispatch-revision",
      "1",
      "--coordinator-epoch",
      "1",
      "--from",
      "term_host",
    ],
  ] as const;
  await Promise.all(
    cases.map(async (arguments_) => {
      const capture = captureIo();
      assert.equal(await cli([...arguments_], "0.0.0", capture.io), 64);
    }),
  );
});
