import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

import {
  MAX_ORCHESTRATION_DISPATCH_SHOW_RESULT_BYTES,
  type OrchestrationRunCreateParameters,
  type OrchestrationTaskInput,
} from "@maiaos/protocol";
import { afterEach, beforeEach, describe, test } from "vitest";

import { NodeRuntimeError } from "../runtime/errors.js";
import { makeSessionTestDatabase } from "../session/storage/testing/database.js";
import { createTerminal } from "../terminal/storage/create.js";
import { terminalCreateRequestDigest } from "../terminal/storage/request-digest.js";

import { openOrchestrationQuestion } from "./mutations.js";
import {
  createOrchestrationRun,
  encodedOrchestrationDispatchShowResult,
  showOrchestrationDispatch,
} from "./storage.js";

const actorId = "actor_local_user";
const recordedAt = "2026-08-11T20:00:00.000Z";
const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const task = (
  clientKey: string,
  dependsOn: readonly string[],
  objective: string,
): OrchestrationTaskInput => ({ clientKey, dependsOn, objective });

describe("local-v1 orchestration Dispatch show storage", () => {
  let database = makeSessionTestDatabase();
  let terminalId = "";

  beforeEach(() => {
    database = makeSessionTestDatabase();
    const terminalParameters = {
      commandId: "command_terminal_dispatch_show",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    terminalId = createTerminal(
      database,
      {
        actorId,
        parameters: terminalParameters,
        platform: "darwin",
        requestDigest: terminalCreateRequestDigest(terminalParameters),
      },
      recordedAt,
    ).terminal.id;
  });

  afterEach(() => {
    database.close();
  });

  const createParameters = (
    commandId: string,
  ): OrchestrationRunCreateParameters => ({
    commandId,
    expectedRevision: "0",
    graph: {
      dispatchTaskKey: "leaf",
      rootTaskKey: "root",
      tasks: [
        task("root", ["mid", "leaf"], "Coordinate the bounded three-task run"),
        task("mid", ["leaf"], "Inspect the intermediate objective"),
        task("leaf", [], "Inspect the selected dispatch objective"),
      ],
    },
    terminalId,
    workspaceId: "workspace_01",
  });

  test("shows one Run-scoped Dispatch, maps a missing row to not found, and writes nothing", () => {
    const firstParameters = createParameters("command_run_dispatch_show_01");
    const first = createOrchestrationRun(
      database,
      {
        actorId,
        parameters: firstParameters,
        requestDigest: digest(firstParameters),
      },
      recordedAt,
    );
    const createdDispatch = first.aggregate.dispatch;
    const shown = showOrchestrationDispatch(database, {
      runId: first.aggregate.run.id,
    });
    assert.equal(shown.method, "run.dispatch.show");
    assert.equal(shown.runId, first.aggregate.run.id);
    assert.equal(shown.dispatch.id, createdDispatch.id);
    assert.equal(shown.dispatch.taskId, createdDispatch.taskId);
    assert.equal(shown.dispatch.attemptId, createdDispatch.attemptId);
    assert.equal(shown.dispatch.terminalId, createdDispatch.terminalId);
    assert.equal(shown.dispatch.revision, createdDispatch.revision);
    assert.equal(shown.dispatch.state, createdDispatch.state);
    assert.equal("failure" in shown.dispatch, false);
    const questionBody = "q".repeat(4096);
    const openedParameters = {
      body: questionBody,
      commandId: "command_run_dispatch_show_question",
      coordinatorEpoch: 1 as const,
      dispatchId: createdDispatch.id,
      expectedDispatchRevision: createdDispatch.revision,
      expectedRunRevision: first.aggregate.run.revision,
      runId: first.aggregate.run.id,
      subject: "Decision",
    };
    openOrchestrationQuestion(
      database,
      {
        actorId,
        parameters: openedParameters,
        requestDigest: digest(openedParameters),
      },
      recordedAt,
    );
    const siblingObjective = "x".repeat(4096);
    const insertSibling = database.prepare(
      `INSERT INTO orchestration_tasks (
         task_id, run_id, client_key, workspace_id, objective, state, revision,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'pending', 1, ?, ?)`,
    );
    Array.from({ length: 20 }, (_, index) =>
      insertSibling.run(
        `task_pad_${String(index).padStart(2, "0")}`,
        first.aggregate.run.id,
        `pad${String(index).padStart(2, "0")}`,
        first.aggregate.run.workspaceId,
        siblingObjective,
        recordedAt,
        recordedAt,
      ),
    );
    const isolated = showOrchestrationDispatch(database, {
      runId: first.aggregate.run.id,
    });
    assert.equal(JSON.stringify(isolated).includes(siblingObjective), false);
    assert.equal(JSON.stringify(isolated).includes(questionBody), false);
    assert.equal(
      Buffer.byteLength(JSON.stringify(shown), "utf8") <=
        MAX_ORCHESTRATION_DISPATCH_SHOW_RESULT_BYTES,
      true,
    );
    const mailboxRevisions = (runId: string) =>
      database
        .prepare(
          `SELECT revision AS revision FROM orchestration_mailboxes
           WHERE run_id = ? ORDER BY mailbox_id`,
        )
        .all(runId);
    const deliveryAttempts = (runId: string) =>
      database
        .prepare(
          `SELECT delivery.attempt_count AS attemptCount
           FROM orchestration_deliveries AS delivery
           JOIN orchestration_mailboxes AS mailbox
             ON mailbox.mailbox_id = delivery.mailbox_id
           WHERE mailbox.run_id = ?`,
        )
        .all(runId);
    const dispatchRevision = (runId: string) =>
      database
        .prepare(
          "SELECT revision AS revision FROM orchestration_dispatches WHERE run_id = ?",
        )
        .get(runId);
    const mailboxBefore = mailboxRevisions(first.aggregate.run.id);
    const deliveryBefore = deliveryAttempts(first.aggregate.run.id);
    const dispatchRevisionBefore = dispatchRevision(first.aggregate.run.id);
    showOrchestrationDispatch(database, { runId: first.aggregate.run.id });
    assert.deepEqual(mailboxRevisions(first.aggregate.run.id), mailboxBefore);
    assert.deepEqual(deliveryAttempts(first.aggregate.run.id), deliveryBefore);
    assert.deepEqual(
      dispatchRevision(first.aggregate.run.id),
      dispatchRevisionBefore,
    );
    assert.throws(
      () =>
        showOrchestrationDispatch(database, {
          runId: "run_missing",
        }),
      (error: unknown) =>
        error instanceof NodeRuntimeError &&
        error.code === "resource_not_found",
    );
    database.exec("PRAGMA foreign_keys = OFF");
    database
      .prepare("DELETE FROM orchestration_dispatches WHERE run_id = ?")
      .run(first.aggregate.run.id);
    database.exec("PRAGMA foreign_keys = ON");
    assert.throws(
      () =>
        showOrchestrationDispatch(database, {
          runId: first.aggregate.run.id,
        }),
      (error: unknown) =>
        error instanceof NodeRuntimeError &&
        error.code === "resource_not_found",
    );
    assert.throws(
      () =>
        encodedOrchestrationDispatchShowResult({
          dispatch: shown.dispatch,
          method: "run.dispatch.show",
          padding: "x".repeat(MAX_ORCHESTRATION_DISPATCH_SHOW_RESULT_BYTES),
          runId: first.aggregate.run.id,
        }),
      (error: unknown) =>
        error instanceof NodeRuntimeError && error.code === "frame_too_large",
    );
  });
});
