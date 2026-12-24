import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import type {
  OrchestrationRunCreateParameters,
  OrchestrationTaskInput,
} from "@maiaos/protocol";

import { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  createTerminal,
  terminalCreateRequestDigest,
} from "../../terminal/storage/index.js";
import { createOrchestrationRun } from "../run-create/index.js";
import type { OrchestrationDatabase } from "../storage/index.js";

export const actorId = "actor_local_user";
export const recordedAt = "2026-08-11T20:00:00.000Z";
export const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export const task = (
  clientKey: string,
  dependsOn: readonly string[],
  objective = `complete ${clientKey}`,
): OrchestrationTaskInput => ({ clientKey, dependsOn, objective });

export const scopedWriteCounts = (
  database: OrchestrationDatabase,
  runId: string,
  commandId: string,
) =>
  database
    .prepare(
      `SELECT
        (SELECT count(*) FROM orchestration_questions
          WHERE run_id = ?) AS questions,
        (SELECT count(*) FROM orchestration_messages
          WHERE run_id = ?) AS messages,
        (SELECT count(*) FROM orchestration_deliveries AS delivery
          JOIN orchestration_mailboxes AS mailbox
            ON mailbox.mailbox_id = delivery.mailbox_id
          WHERE mailbox.run_id = ?) AS deliveries,
        (SELECT count(*) FROM command_receipts
          WHERE command_id = ?) AS receipts`,
    )
    .get(runId, runId, runId, commandId);

export const saturatedOrchestrationError = (run: () => unknown): void => {
  let failure: unknown;
  try {
    run();
  } catch (error) {
    failure = error;
  }
  assert.ok(failure instanceof NodeRuntimeError);
  assert.equal(failure.code, "saturated");
};

export const createFixtureTerminal = (
  database: OrchestrationDatabase,
): string => {
  const terminalParameters = {
    commandId: "command_terminal_orchestration",
    expectedRevision: "0",
    workspaceId: "workspace_01",
  } as const;
  return createTerminal(
    database,
    {
      actorId,
      parameters: terminalParameters,
      platform: "darwin",
      requestDigest: terminalCreateRequestDigest(terminalParameters),
    },
    recordedAt,
  ).terminal.id;
};

export const createRunParameters = (
  terminalId: string,
  commandId: string,
  tasks: readonly OrchestrationTaskInput[] = [
    task("root", ["leaf"]),
    task("leaf", []),
  ],
): OrchestrationRunCreateParameters => ({
  commandId,
  expectedRevision: "0",
  graph: {
    dispatchTaskKey: "leaf",
    rootTaskKey: "root",
    tasks,
  },
  terminalId,
  workspaceId: "workspace_01",
});

export const createFixtureRun = (
  database: OrchestrationDatabase,
  terminalId: string,
  commandId = "command_run_01",
) => {
  const parameters = createRunParameters(terminalId, commandId);
  return createOrchestrationRun(
    database,
    { actorId, parameters, requestDigest: digest(parameters) },
    recordedAt,
  );
};

export const attachFixtureLiveSidecar = (
  database: OrchestrationDatabase,
  targetTerminalId: string,
  deletedAt?: string,
): void => {
  database
    .prepare(
      `INSERT INTO terminal_live_generations(
        terminal_id, generation, cleanup_state, created_at, updated_at
      ) VALUES (?, 1, 'pending', ?, ?)`,
    )
    .run(targetTerminalId, recordedAt, recordedAt);
  database
    .prepare(
      `INSERT INTO terminal_live_sessions(
        terminal_id, generation, state, cleanup_state, revision,
        columns, rows, deleted_at, created_at, updated_at
      ) VALUES (?, 1, 'creating', 'pending', 1, 80, 24,
        NULLIF(?, ''), ?, ?)`,
    )
    .run(targetTerminalId, deletedAt ?? "", recordedAt, recordedAt);
};
