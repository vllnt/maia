import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { makeTestCli } from "../testing/cli.js";

import { captureIo, makeDependencies } from "./testing/dependencies.js";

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
    /schemaVersion|objective|createdAt|updatedAt|workspaceId|socket|token|\/Users\/|profile/u,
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
  assert.doesNotMatch(output, /objective|schemaVersion|createdAt/u);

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
    /"result":\{"method"|schemaVersion|createdAt|updatedAt|workspaceId/u,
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
