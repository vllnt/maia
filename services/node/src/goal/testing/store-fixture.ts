import type { DatabaseSync } from "node:sqlite";

import { Effect, Option, Semaphore } from "effect";

import { makePreviewProofs } from "../../session/preview-proof/index.js";
import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../../testing/database/index.js";
import type { GoalRequest } from "../records/index.js";
import {
  type GoalDatabaseOperations,
  makeGoalDatabaseOperations,
} from "../store/index.js";

export const OPERATOR = "actor_local_user";

/** The null a goal result or event carries for a missing value; the lint rule bans the literal. */
export const absent = Option.getOrNull(Option.none());

/** The runtime a Session runs on: a Claude Code or Codex executor, or Pi, which has no executor. */
export type GoalTestRuntime = "claude-code" | "codex-cli" | "pi";

/** Binds a Session to the account of its executor, creating that account on first use. */
const bindExecutor = (
  database: DatabaseSync,
  sessionId: string,
  executor: Exclude<GoalTestRuntime, "pi">,
): void => {
  const connectionId = `connection_${executor.replaceAll("-", "_")}`;
  database
    .prepare(
      `INSERT OR IGNORE INTO connections(connection_id, name, executor, config_root_kind,
         config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
       VALUES (?, ?, ?, 'system-default', NULL, 'enabled', 8, 1, ?, ?)`,
    )
    .run(
      connectionId,
      executor,
      executor,
      sessionTestRecordedAt,
      sessionTestRecordedAt,
    );
  database
    .prepare(
      `INSERT INTO session_executor_bindings(session_id, executor, connection_id, created_at)
       VALUES (?, ?, ?, ?)`,
    )
    .run(sessionId, executor, connectionId, sessionTestRecordedAt);
};

/** A Session row the way a launch leaves it: a Claude Code Session unless the runtime says otherwise. */
export const insertSession = (
  database: DatabaseSync,
  sessionId: string,
  runtime: GoalTestRuntime = "claude-code",
): void => {
  database.exec("PRAGMA foreign_keys = OFF");
  if (runtime !== "pi") bindExecutor(database, sessionId, runtime);
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES (?, 'workspace_01', 1, ?, ?, 'running', 1, ?, ?)`,
    )
    .run(
      sessionId,
      runtime === "pi" ? "pi" : "codex",
      runtime === "pi" ? "pi-rpc" : "codex",
      sessionTestRecordedAt,
      sessionTestRecordedAt,
    );
  database.exec("PRAGMA foreign_keys = ON");
};

/** One queued turn with its receipt, and one durable stream record: the history a goal change must leave alone. */
export const insertTurnHistory = (
  database: DatabaseSync,
  sessionId: string,
): void => {
  database
    .prepare(
      `INSERT INTO command_receipts(command_id, receipt_id, method, request_digest,
         result_json, event_cursor, created_at, actor_id, target_type, target_id)
       VALUES ('command_turn', 'receipt_turn', 'turn.send', 'digest', '{}', 0, ?,
         'actor_local_user', 'session', ?)`,
    )
    .run(sessionTestRecordedAt, sessionId);
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
         revision, session_revision, created_at, updated_at)
       VALUES ('turn_01', ?, 'command_turn', 'queued', 'review the diff', 1, 1, ?, ?)`,
    )
    .run(sessionId, sessionTestRecordedAt, sessionTestRecordedAt);
  database
    .prepare(
      `INSERT INTO session_stream_records(session_id, sequence, record_type,
         turn_id, item_id, epoch, record_json, recorded_at)
       VALUES (?, 1, 'turn.started', 'turn_01', NULL, 'epoch_01', '{}', ?)`,
    )
    .run(sessionId, sessionTestRecordedAt);
};

export type GoalTestStore = {
  readonly database: DatabaseSync;
  readonly operations: GoalDatabaseOperations;
  readonly run: (
    request: GoalRequest,
  ) => ReturnType<GoalDatabaseOperations["executeGoalRequest"]>;
};

/** The Node's migrated database with its goal operations and the Session `session_01`. */
export const makeGoalTestStore = Effect.gen(function* () {
  const database = makeSessionTestDatabase();
  insertSession(database, "session_01");
  const operations = makeGoalDatabaseOperations({
    database,
    previewProofs: makePreviewProofs(),
    semaphore: yield* Semaphore.make(1),
  });
  return {
    database,
    operations,
    run: (request) => operations.executeGoalRequest(OPERATOR, request),
  } satisfies GoalTestStore;
});

export const setGoal = (input: {
  readonly commandId?: string;
  readonly sessionId?: string;
  readonly text?: string;
}) =>
  ({
    method: "goal.set",
    parameters: {
      commandId: input.commandId ?? "command_set",
      sessionId: input.sessionId ?? "session_01",
      text: input.text ?? "Ship the slice.",
    },
  }) as const;

export const updateGoal = (input: {
  readonly commandId?: string;
  readonly expectedRevision?: string;
  readonly sessionId?: string;
  readonly text?: string;
}) =>
  ({
    method: "goal.update",
    parameters: {
      commandId: input.commandId ?? "command_update",
      expectedRevision: input.expectedRevision ?? "1",
      sessionId: input.sessionId ?? "session_01",
      text: input.text ?? "Ship the slice and its docs.",
    },
  }) as const;

export const clearGoal = (input: {
  readonly commandId?: string;
  readonly expectedRevision?: string;
  readonly sessionId?: string;
}) =>
  ({
    method: "goal.clear",
    parameters: {
      commandId: input.commandId ?? "command_clear",
      expectedRevision: input.expectedRevision ?? "1",
      sessionId: input.sessionId ?? "session_01",
    },
  }) as const;

export const showGoal = (sessionId = "session_01") =>
  ({ method: "goal.show", parameters: { sessionId } }) as const;

export const markGoal = (input: {
  readonly commandId?: string;
  readonly evidence?: string;
  readonly expectedRevision: string;
  readonly line: number;
  readonly sessionId?: string;
}) =>
  ({
    method: "goal.mark",
    parameters: {
      commandId: input.commandId ?? `command_mark_${String(input.line)}`,
      evidence: input.evidence ?? `commit ${String(input.line).repeat(7)}`,
      expectedRevision: input.expectedRevision,
      line: input.line,
      sessionId: input.sessionId ?? "session_01",
    },
  }) as const;

export const transitionGoal = (input: {
  readonly commandId?: string;
  readonly expectedRevision: string;
  readonly sessionId?: string;
  readonly state:
    "active" | "blocked" | "cancelled" | "done" | "failed" | "paused";
}) =>
  ({
    method: "goal.transition",
    parameters: {
      commandId:
        input.commandId ?? `command_${input.state}_${input.expectedRevision}`,
      expectedRevision: input.expectedRevision,
      sessionId: input.sessionId ?? "session_01",
      state: input.state,
    },
  }) as const;
