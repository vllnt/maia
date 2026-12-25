import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { readBoundedStdin } from "../command-line/index.js";
import type { CliDependencies } from "../index.js";
import { makeTestCli } from "../testing/cli.js";

import {
  asyncInput,
  captureIo,
  makeDependencies,
  withOptionValue,
  withoutOption,
} from "./testing/dependencies.js";
import { inboxAckArguments, inboxCheckArguments } from "./testing/inbox.js";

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
