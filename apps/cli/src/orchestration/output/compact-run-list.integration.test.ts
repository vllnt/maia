import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { makeTestCli } from "../../testing/cli.js";
import { captureIo, makeDependencies } from "../testing/dependencies.js";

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
