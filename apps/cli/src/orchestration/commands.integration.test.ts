import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { makeTestCli } from "../testing/cli.js";

import { captureIo, makeDependencies } from "./testing/dependencies.js";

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
    /"result":\{"method"|schemaVersion|createdAt|updatedAt|assigneeHandle|preamble/u,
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
