import assert from "node:assert/strict";
import test from "node:test";

import type {
  OrchestrationInboxAckResult,
  OrchestrationInboxCheckResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { makeTestCli } from "../../testing/cli.js";
import { captureIo, makeDependencies } from "../testing/dependencies.js";
import {
  inboxAckArguments,
  mailbox,
  pendingDelivery,
  recordedAt,
} from "../testing/inbox.js";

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
  const { projectRunShowResult } = await import("./index.js");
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
