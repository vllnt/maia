import assert from "node:assert/strict";
import test from "node:test";

import { EXECUTOR_IDS } from "@maiaos/sdk";

import { makeTestCli } from "../../testing/cli.js";
import {
  ACCOUNT_ROOT,
  EXECUTORS_REPORT,
  FIRST_ACCOUNT,
  SECOND_ACCOUNT,
} from "../../testing/executors.js";
import {
  absentNodeConnector,
  type ScriptedAnswer,
  scriptedCall,
  scriptedDependencies,
} from "../../testing/scripted-node.js";

const field = (value: unknown, name: string): unknown =>
  Reflect.get(new Object(value), name);

/** A Node that lists the fixture's executors and refuses an executor it does not register. */
const nodeAnswer = (payload: unknown): ScriptedAnswer => {
  if (field(payload, "method") === "connection.executors.list")
    return {
      ok: true,
      result: {
        executors: EXECUTORS_REPORT,
        method: "connection.executors.list",
      },
    };
  const executor = EXECUTORS_REPORT.find(
    ({ executor: id }) =>
      id === field(field(payload, "parameters"), "executor"),
  );
  return executor === undefined
    ? {
        error: {
          code: "resource_not_found",
          message:
            "The unknown-executor executor is not registered on this node.",
          retryable: false,
        },
        ok: false,
      }
    : { ok: true, result: { executor, method: "connection.executors.show" } };
};

const run = async (argv: readonly string[]) => {
  const requests: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await makeTestCli(
    scriptedDependencies(absentNodeConnector, {
      call: scriptedCall(nodeAnswer, requests),
    }),
  )(argv, "0.0.0", {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  });
  return { code, requests, stderr: stderr.join(""), stdout: stdout.join("") };
};

/** The fixture as the CLI prints it: an account's config root keeps its kind and loses its path. */
const redacted = EXECUTORS_REPORT.map((entry) => ({
  ...entry,
  connections: entry.connections.map((item) => ({
    ...item,
    connection: {
      ...item.connection,
      configRoot: { kind: item.connection.configRoot.kind },
    },
  })),
}));

void test("executors list reports every account of each executor with its login, usage and models, and no path", async () => {
  const listed = await run(["--json", "executors", "list"]);
  assert.equal(listed.code, 0);
  assert.deepEqual(listed.requests, [
    { method: "connection.executors.list", parameters: {} },
  ]);
  assert.deepEqual(JSON.parse(listed.stdout).result, {
    command: "connection.executors.list",
    result: { executors: redacted, method: "connection.executors.list" },
  });
  assert.equal(listed.stdout.includes(ACCOUNT_ROOT), false);
});

void test("executors list prints one line per account and keeps an executor without one", async () => {
  const listed = await run(["executors", "list"]);
  assert.equal(listed.code, 0);
  assert.match(
    listed.stdout,
    /^EXECUTOR +CONNECTION +NAME +STATE +LOGIN +USAGE +MODELS$/mu,
  );
  assert.match(
    listed.stdout,
    new RegExp(
      `^${EXECUTOR_IDS.codex} +${FIRST_ACCOUNT} +account-a +enabled +signed-in +5h 42% resets 2026-11-19T15:00Z +-$`,
      "mu",
    ),
  );
  assert.match(
    listed.stdout,
    new RegExp(
      `^${EXECUTOR_IDS.codex} +${SECOND_ACCOUNT} +account-b +disabled +signed-out +usage unavailable: Signed out\\. +-$`,
      "mu",
    ),
  );
  assert.match(
    listed.stdout,
    new RegExp(`^${EXECUTOR_IDS.claudeCode} +-( +-)+$`, "mu"),
  );
  assert.equal(listed.stdout.includes(ACCOUNT_ROOT), false);
});

void test("executors show names an executor's capabilities and both of its accounts", async () => {
  const json = await run(["--json", "executors", "show", EXECUTOR_IDS.codex]);
  assert.equal(json.code, 0);
  assert.deepEqual(json.requests, [
    {
      method: "connection.executors.show",
      parameters: { executor: EXECUTOR_IDS.codex },
    },
  ]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "connection.executors.show",
    result: { executor: redacted[0], method: "connection.executors.show" },
  });
  assert.equal(json.stdout.includes(ACCOUNT_ROOT), false);
  const text = await run(["executors", "show", EXECUTOR_IDS.codex]);
  assert.match(
    text.stdout,
    new RegExp(`^Executor: +${EXECUTOR_IDS.codex}$`, "mu"),
  );
  assert.match(
    text.stdout,
    /^Capabilities: +contextHandoff, fork, turnStart$/mu,
  );
  assert.match(
    text.stdout,
    new RegExp(`^${EXECUTOR_IDS.codex} +${FIRST_ACCOUNT} `, "mu"),
  );
  assert.match(
    text.stdout,
    new RegExp(`^${EXECUTOR_IDS.codex} +${SECOND_ACCOUNT} `, "mu"),
  );
});

void test("executors show reports an executor the Node does not register", async () => {
  const missing = await run(["executors", "show", "unknown-executor"]);
  assert.notEqual(missing.code, 0);
  assert.match(
    missing.stderr,
    /The unknown-executor executor is not registered on this node\./u,
  );
});

void test("executors list and show refuse a wrong number of arguments before any request", async () => {
  const runs = await Promise.all([
    run(["executors", "list", "extra"]),
    run(["executors", "show"]),
    run(["executors", "show", EXECUTOR_IDS.codex, "extra"]),
  ]);
  assert.deepEqual(
    runs.map(({ code, requests }) => [code, requests]),
    [
      [64, []],
      [64, []],
      [64, []],
    ],
  );
});
