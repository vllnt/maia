import assert from "node:assert/strict";
import { Buffer } from "node:buffer";

import {
  MAX_ORCHESTRATION_TASK_LIST_RESULT_BYTES,
  MAX_ORCHESTRATION_TASK_SHOW_RESULT_BYTES,
  type OrchestrationRunCreateParameters,
  type OrchestrationTaskInput,
} from "@maiaos/protocol";
import { afterEach, beforeEach, describe, test } from "vitest";

import { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  createTerminal,
  terminalCreateRequestDigest,
} from "../../terminal/storage/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
} from "../../testing/database/index.js";
import { createOrchestrationRun } from "../run-create/index.js";
import {
  actorId,
  createFixtureRun,
  createFixtureTerminal,
  createRunParameters,
  digest,
  recordedAt,
  task,
} from "../testing/orchestration-fixture.js";

import {
  encodedOrchestrationTaskListResult,
  encodedOrchestrationTaskShowResult,
  listOrchestrationTasks,
  showOrchestrationTask,
} from "./tasks.js";

describe("local-v1 orchestration storage", () => {
  let database = makeSessionTestDatabase();
  let terminalId = "";

  beforeEach(() => {
    database = makeSessionTestDatabase();
    terminalId = createFixtureTerminal(database);
  });

  afterEach(() => {
    database.close();
  });

  const createParameters = (
    commandId: string,
    tasks?: readonly OrchestrationTaskInput[],
  ): OrchestrationRunCreateParameters =>
    createRunParameters(terminalId, commandId, tasks);

  const createRun = (commandId = "command_run_01") =>
    createFixtureRun(database, terminalId, commandId);

  test("lists Run-scoped Tasks by sequence and fails closed for another Run", () => {
    const first = createRun("command_run_task_list_01");
    const secondWorkspace = "workspace_task_list_other";
    seedSessionTestWorkspace(database, {
      projectId: "project_01",
      revision: 1n,
      workspaceId: secondWorkspace,
    });
    const secondTerminalParameters = {
      commandId: "command_terminal_task_list_other",
      expectedRevision: "0",
      workspaceId: secondWorkspace,
    } as const;
    const secondTerminalId = createTerminal(
      database,
      {
        actorId,
        parameters: secondTerminalParameters,
        platform: "darwin",
        requestDigest: terminalCreateRequestDigest(secondTerminalParameters),
      },
      recordedAt,
    ).terminal.id;
    const secondParameters = {
      ...createParameters("command_run_task_list_02"),
      terminalId: secondTerminalId,
      workspaceId: secondWorkspace,
    };
    const second = createOrchestrationRun(
      database,
      {
        actorId,
        parameters: secondParameters,
        requestDigest: digest(secondParameters),
      },
      recordedAt,
    );
    const empty = listOrchestrationTasks(database, {
      afterCursor: String(Number.MAX_SAFE_INTEGER),
      limit: 32,
      runId: first.aggregate.run.id,
    });
    assert.deepEqual(empty.items, []);
    assert.equal(empty.nextCursor, undefined);
    assert.equal(empty.runId, first.aggregate.run.id);
    const firstPage = listOrchestrationTasks(database, {
      afterCursor: "0",
      limit: 1,
      runId: first.aggregate.run.id,
    });
    assert.equal(firstPage.items.length, 1);
    assert.equal(firstPage.items[0]?.id, first.aggregate.tasks[0]?.id);
    assert.equal(firstPage.items[0]?.runId, first.aggregate.run.id);
    assert.equal("objective" in (firstPage.items[0] ?? {}), false);
    assert.equal(typeof firstPage.nextCursor, "string");
    const secondPage = listOrchestrationTasks(database, {
      afterCursor: firstPage.nextCursor ?? "0",
      limit: 1,
      runId: first.aggregate.run.id,
    });
    assert.equal(secondPage.items[0]?.id, first.aggregate.tasks[1]?.id);
    assert.equal(secondPage.nextCursor, undefined);
    const other = listOrchestrationTasks(database, {
      afterCursor: "0",
      limit: 32,
      runId: second.aggregate.run.id,
    });
    assert.equal(
      other.items.every((task) => task.runId === second.aggregate.run.id),
      true,
    );
    assert.equal(
      other.items.some((task) =>
        first.aggregate.tasks.some((owned) => owned.id === task.id),
      ),
      false,
    );
    assert.throws(
      () =>
        listOrchestrationTasks(database, {
          afterCursor: "0",
          limit: 32,
          runId: "run_missing",
        }),
      (error: unknown) =>
        error instanceof NodeRuntimeError &&
        error.code === "resource_not_found",
    );
    const selected = database
      .prepare(
        `SELECT task_id AS id, run_id AS runId, client_key AS clientKey,
           workspace_id AS workspaceId, state, revision,
           created_at AS createdAt, updated_at AS updatedAt, sequence
         FROM orchestration_tasks WHERE run_id = ? ORDER BY sequence`,
      )
      .all(first.aggregate.run.id) as readonly Record<string, unknown>[];
    assert.equal(
      selected.every((row) => !Object.hasOwn(row, "objective")),
      true,
    );
    assert.throws(
      () =>
        encodedOrchestrationTaskListResult({
          items: [],
          nextCursor: undefined,
          padding: "x".repeat(MAX_ORCHESTRATION_TASK_LIST_RESULT_BYTES),
          runId: first.aggregate.run.id,
        }),
      (error: unknown) =>
        error instanceof NodeRuntimeError && error.code === "frame_too_large",
    );
  });

  test("shows one Run-scoped Task, fails closed across Runs, and writes nothing", () => {
    const firstParameters = createParameters("command_run_task_show_01", [
      task("root", ["mid", "leaf"], "Coordinate the bounded three-task run"),
      task("mid", ["leaf"], "Inspect the intermediate objective"),
      task("leaf", [], "Inspect the selected dispatch objective"),
    ]);
    const first = createOrchestrationRun(
      database,
      {
        actorId,
        parameters: firstParameters,
        requestDigest: digest(firstParameters),
      },
      recordedAt,
    );
    const secondWorkspace = "workspace_task_show_other";
    seedSessionTestWorkspace(database, {
      projectId: "project_01",
      revision: 1n,
      workspaceId: secondWorkspace,
    });
    const secondTerminalParameters = {
      commandId: "command_terminal_task_show_other",
      expectedRevision: "0",
      workspaceId: secondWorkspace,
    } as const;
    const secondTerminalId = createTerminal(
      database,
      {
        actorId,
        parameters: secondTerminalParameters,
        platform: "darwin",
        requestDigest: terminalCreateRequestDigest(secondTerminalParameters),
      },
      recordedAt,
    ).terminal.id;
    const secondParameters = {
      ...createParameters("command_run_task_show_02"),
      terminalId: secondTerminalId,
      workspaceId: secondWorkspace,
    };
    const second = createOrchestrationRun(
      database,
      {
        actorId,
        parameters: secondParameters,
        requestDigest: digest(secondParameters),
      },
      recordedAt,
    );
    const dispatchTask = first.aggregate.tasks.find(
      (item) => item.id === first.aggregate.run.dispatchTaskId,
    );
    const midTask = first.aggregate.tasks.find(
      (item) => item.clientKey === "mid",
    );
    const rootTask = first.aggregate.tasks.find(
      (item) => item.clientKey === "root",
    );
    assert.ok(dispatchTask);
    assert.ok(midTask);
    assert.ok(rootTask);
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
    const shown = showOrchestrationTask(database, {
      runId: first.aggregate.run.id,
      taskId: dispatchTask.id,
    });
    assert.equal(shown.method, "run.task.show");
    assert.equal(shown.runId, first.aggregate.run.id);
    assert.equal(shown.taskId, dispatchTask.id);
    assert.equal(shown.task.id, dispatchTask.id);
    assert.equal(shown.task.runId, first.aggregate.run.id);
    assert.equal(
      shown.task.objective,
      "Inspect the selected dispatch objective",
    );
    assert.deepEqual(shown.task.dependencyTaskIds, []);
    assert.equal(JSON.stringify(shown).includes(siblingObjective), false);
    assert.equal(
      Buffer.byteLength(JSON.stringify(shown), "utf8") <=
        MAX_ORCHESTRATION_TASK_SHOW_RESULT_BYTES,
      true,
    );
    const shownMid = showOrchestrationTask(database, {
      runId: first.aggregate.run.id,
      taskId: midTask.id,
    });
    assert.equal(shownMid.task.objective, "Inspect the intermediate objective");
    assert.deepEqual(shownMid.task.dependencyTaskIds, [dispatchTask.id]);
    assert.equal(shownMid.task.dependencyTaskIds.includes("leaf"), false);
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
    const taskRevision = (taskId: string) =>
      database
        .prepare(
          "SELECT revision AS revision FROM orchestration_tasks WHERE task_id = ?",
        )
        .get(taskId);
    const mailboxBefore = mailboxRevisions(first.aggregate.run.id);
    const deliveryBefore = deliveryAttempts(first.aggregate.run.id);
    const taskRevisionBefore = taskRevision(dispatchTask.id);
    showOrchestrationTask(database, {
      runId: first.aggregate.run.id,
      taskId: dispatchTask.id,
    });
    assert.deepEqual(mailboxRevisions(first.aggregate.run.id), mailboxBefore);
    assert.deepEqual(deliveryAttempts(first.aggregate.run.id), deliveryBefore);
    assert.deepEqual(taskRevision(dispatchTask.id), taskRevisionBefore);
    assert.throws(
      () =>
        showOrchestrationTask(database, {
          runId: "run_missing",
          taskId: dispatchTask.id,
        }),
      (error: unknown) =>
        error instanceof NodeRuntimeError &&
        error.code === "resource_not_found",
    );
    assert.throws(
      () =>
        showOrchestrationTask(database, {
          runId: first.aggregate.run.id,
          taskId: "task_missing",
        }),
      (error: unknown) =>
        error instanceof NodeRuntimeError &&
        error.code === "resource_not_found",
    );
    assert.throws(
      () =>
        showOrchestrationTask(database, {
          runId: first.aggregate.run.id,
          taskId: second.aggregate.tasks[0]?.id ?? "task_other",
        }),
      (error: unknown) =>
        error instanceof NodeRuntimeError &&
        error.code === "resource_not_found",
    );
    assert.throws(
      () =>
        encodedOrchestrationTaskShowResult({
          method: "run.task.show",
          padding: "x".repeat(MAX_ORCHESTRATION_TASK_SHOW_RESULT_BYTES),
          runId: first.aggregate.run.id,
          task: shown.task,
          taskId: dispatchTask.id,
        }),
      (error: unknown) =>
        error instanceof NodeRuntimeError && error.code === "frame_too_large",
    );
  });
});
