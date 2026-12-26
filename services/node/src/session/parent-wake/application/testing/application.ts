import { Effect, Ref, Schema, Semaphore } from "effect";

import { openApproval } from "../../../../approval/index.js";
import { makeGoalDatabaseOperations } from "../../../../goal/index.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../runtime/errors/index.js";
import { findPersistedCommand } from "../../../../storage/journal/index.js";
import {
  grantTestConnection,
  seedTestConnection,
} from "../../../../testing/connection-access.js";
import { makeSessionTestDatabase } from "../../../../testing/database.js";
import {
  steerUnsupported,
  vendorExecutorRegistry,
} from "../../../../testing/fake-runtimes/index.js";
import { makeReadySession } from "../../../../testing/ready-session.js";
import { makePreviewProofs } from "../../../preview-proof/index.js";
import { insertSessionExecutorBinding } from "../../../storage/executor/index.js";
import {
  readSession,
  sessionRuntimeProfile,
  showSession,
} from "../../../storage/index.js";
import {
  checkTurnSend,
  claimNextQueuedTurn,
  completeTurn,
  failTurn,
  interruptTurn,
  markTurnRunning,
  sendTurn,
  showTurn,
  turnSendRequestDigest,
} from "../../../turn/storage/index.js";
import {
  CHILD_WAKE_BATCH,
  type ChildTurnSettledState,
  makeChildWakeDatabaseOperations,
} from "../../storage/index.js";
import { type ParentWakeServices, sendPendingChildWakes } from "../index.js";

/** The SQLite handle the Session readers take; a new `node:sqlite` import fails `sqlite-type-import`. */
type Database = Parameters<typeof readSession>[0];

export const AT = "2026-08-10T08:00:10.000Z";
export const CHILD_WORDS = "child-only words that must not reach the parent";

const unexpected = () =>
  Effect.fail(
    makeNodeRuntimeError("internal_error", "The test took an unexpected path."),
  );

export const read = <TValue>(
  operation: () => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(error, "storage_failed", "The read failed."),
    try: operation,
  });

const unusedOperations = {
  acknowledgeTurnInterrupt: unexpected,
  cancelTurn: unexpected,
  claimPreparedTurnInterrupt: unexpected,
  commit: unexpected,
  editTurn: unexpected,
  fenceTurnInterruptUnknown: unexpected,
  prepareTurnInterrupt: unexpected,
  promoteTurn: unexpected,
  readTurnInterrupt: unexpected,
  readTurnQueue: unexpected,
  settleTurnInterrupt: unexpected,
};

const databaseOperations = (
  database: Database,
): ParentWakeServices["database"] => ({
  ...makeChildWakeDatabaseOperations({
    database,
    semaphore: Semaphore.makeUnsafe(1),
  }),
  ...unusedOperations,
  checkTurnSend: (parameters) =>
    read(() => {
      checkTurnSend(database, { parameters }, AT);
    }),
  findCommand: (input) => read(() => findPersistedCommand(database, input)),
  previewProofs: makePreviewProofs(),
  readSessionIdentity: (sessionId) =>
    read(() => sessionRuntimeProfile(readSession(database, sessionId))),
  sendTurn: (input) => read(() => sendTurn(database, input, AT)),
  showSession: (sessionId) => read(() => showSession(database, sessionId)),
  showTurn: (turnId) => read(() => showTurn(database, turnId)),
  spendGoalBudget: makeGoalDatabaseOperations({
    database,
    previewProofs: makePreviewProofs(),
    semaphore: Semaphore.makeUnsafe(1),
  }).spendGoalBudget,
});

/** The Node's turn path and wake rows over one real database, as the Node composes them. */
export const servicesFor = (database: Database): ParentWakeServices => ({
  database: databaseOperations(database),
  executors: vendorExecutorRegistry({
    activateSession: unexpected,
    interruptRunningTurn: unexpected,
    observeSessions: Effect.succeed([]),
    steerRunningTurn: steerUnsupported,
    stopSession: unexpected,
    wakeSession: () => Effect.void,
  }),
  pi: { interruptRunningTurn: unexpected, wakeSession: () => Effect.void },
});

/** One pass of a Node's wake sender, with the cursor a Node holds from its start. */
export const sender = (database: Database) =>
  sendPendingChildWakes(servicesFor(database), Ref.makeUnsafe(0));

const linkChild = (database: Database, child: string, parent: string) =>
  database
    .prepare(
      `INSERT INTO session_delegations(child_session_id, parent_session_id,
        bound_host_authority, created_at) VALUES (?, ?, 0, ?)`,
    )
    .run(child, parent, AT);

/** One more child of `parent`, linked by a delegation. */
export const addChild = (
  database: Database,
  parent: string,
  suffix: string,
) => {
  const child = makeReadySession(database, suffix);
  linkChild(database, child, parent);
  return child;
};

/** A parent, opted in or not, and one child linked to it by a delegation. */
export const makeFamily = (options: { readonly optIn: boolean }) => {
  const database = makeSessionTestDatabase();
  const parent = makeReadySession(database, "", {
    wakeOnChildSettle: options.optIn,
  });
  const child = makeReadySession(database, "_child");
  linkChild(database, child, parent);
  return { child, database, parent };
};

let turnCount = 0;

const endTurn = (
  database: Database,
  turnId: string,
  state: ChildTurnSettledState,
): void => {
  if (state === "completed")
    completeTurn(
      database,
      { responseText: `Answer with ${CHILD_WORDS}`, turnId },
      AT,
    );
  else if (state === "interrupted") interruptTurn(database, turnId, AT);
  else
    failTurn(
      database,
      {
        reason: state === "failed" ? "runtime_failed" : "runtime_exited",
        state,
        turnId,
      },
      AT,
    );
};

/** Runs one child turn to the end `state` names; returns its ID. */
export const settleChildTurn = (
  database: Database,
  child: string,
  state: ChildTurnSettledState,
): string => {
  turnCount += 1;
  const parameters = {
    commandId: `command_child_turn_${String(turnCount)}`,
    expectedRevision: readSession(database, child).revision,
    input: { text: `Prompt with ${CHILD_WORDS}`, type: "text" },
    sessionId: child,
  } as const;
  const { turn } = sendTurn(
    database,
    {
      actorId: "actor_local_user",
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    },
    AT,
  );
  claimNextQueuedTurn(database, child, AT);
  markTurnRunning(
    database,
    { runtimeTurnId: `runtime_${String(turnCount)}`, turnId: turn.id },
    AT,
  );
  endTurn(database, turn.id, state);
  return turn.id;
};

const askOptions = {
  options: [
    { label: "main", optionId: "option_1" },
    { label: "next", optionId: "option_2" },
  ],
};

/** Opens a question or a command approval for the child; returns its ID. */
export const ask = (
  database: Database,
  child: string,
  kind: "command" | "question",
): string => {
  turnCount += 1;
  const approvalId = `approval_${String(turnCount)}`;
  openApproval(
    database,
    {
      approvalId,
      executor: "codex-cli",
      forSessionOffered: false,
      kind,
      sessionId: child,
      summary: `Ask with ${CHILD_WORDS}`,
      turnId: "turn_x",
      workspaceId: "workspace_01",
      ...(kind === "question" ? askOptions : {}),
    },
    { expiresAt: "2026-08-10T09:00:10.000Z", now: AT },
  );
  return approvalId;
};

/** `count` more opted-in parents, each with one wake waiting from a child of its own. */
export const makeWaitingParents = (
  database: Database,
  label: string,
  count: number,
): readonly string[] =>
  Array.from({ length: count }, (_, index) => {
    const suffix = `_${label}_${String(index)}`;
    const parent = makeReadySession(database, `${suffix}_parent`, {
      wakeOnChildSettle: true,
    });
    settleChildTurn(
      database,
      addChild(database, parent, `${suffix}_child`),
      "completed",
    );
    return parent;
  });

const activationCopySchema = Schema.Struct({
  commandId: Schema.String,
  runtimeSessionId: Schema.String,
  threadId: Schema.String,
  version: Schema.String,
  workingDirectory: Schema.String,
});

type ActivationCopy = typeof activationCopySchema.Type;

const takeActivation = (
  database: Database,
  sessionId: string,
): ActivationCopy =>
  Schema.decodeUnknownSync(activationCopySchema)(
    database
      .prepare(
        `DELETE FROM session_runtime_activations WHERE session_id = ?
         RETURNING command_id AS commandId, working_directory AS workingDirectory,
           runtime_thread_id AS threadId, runtime_session_id AS runtimeSessionId,
           executable_version AS version`,
      )
      .get(sessionId),
  );

const restoreCodexActivation = (
  database: Database,
  sessionId: string,
  activation: ActivationCopy,
): void => {
  database
    .prepare(
      "UPDATE sessions SET runtime = 'codex', profile = 'codex' WHERE session_id = ?",
    )
    .run(sessionId);
  database
    .prepare(
      `INSERT INTO session_runtime_activations(session_id, command_id, runtime,
         profile, status, working_directory, runtime_thread_id, runtime_session_id,
         executable_version, created_at, updated_at)
       VALUES (?, ?, 'codex', 'codex', 'ready', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      sessionId,
      activation.commandId,
      activation.workingDirectory,
      activation.threadId,
      activation.runtimeSessionId,
      activation.version,
      AT,
      AT,
    );
};

const bindLimitedParent = (
  database: Database,
  sessionId: string,
  connectionId: string,
): void => {
  insertSessionExecutorBinding(database, {
    executor: { connectionId, kind: "codex-cli" },
    recordedAt: AT,
    sessionId,
  });
  restoreCodexActivation(
    database,
    sessionId,
    takeActivation(database, sessionId),
  );
};

/** Running parents on a limited account, one wake turn waiting each: one more than a pass sends. */
export const makeLimitedParents = (database: Database): readonly string[] => {
  const limited = makeWaitingParents(database, "limited", CHILD_WAKE_BATCH + 1);
  const connectionId = seedTestConnection(database, "limited", {
    maxConcurrentSessions: 16,
  });
  grantTestConnection(database, connectionId, {
    id: "project_01",
    kind: "project",
  });
  database
    .prepare(
      `UPDATE connections SET limited_until = '2099-01-01T00:00:00.000Z',
        revision = revision + 1 WHERE connection_id = ?`,
    )
    .run(connectionId);
  limited.forEach((sessionId) => {
    bindLimitedParent(database, sessionId, connectionId);
  });
  return limited;
};

const parentTurnRow = Schema.Struct({
  actorId: Schema.String,
  commandId: Schema.String,
  state: Schema.String,
  text: Schema.String,
  turnId: Schema.String,
});

/** The turns queued on a Session, with the actor whose command queued each. */
export const turnsOf = (database: Database, sessionId: string) =>
  database
    .prepare(
      `SELECT t.turn_id AS turnId, t.command_id AS commandId, t.state,
        t.input_text AS text, r.actor_id AS actorId
      FROM session_turns t JOIN command_receipts r ON r.command_id = t.command_id
      WHERE t.session_id = ? ORDER BY t.sequence`,
    )
    .all(sessionId)
    .map((row) => Schema.decodeUnknownSync(parentTurnRow)(row));

const wakeRow = Schema.Struct({
  outcome: Schema.String,
  turnState: Schema.String,
  wakeTurnId: Schema.NullOr(Schema.String),
});

export const wakesOf = (database: Database, parent: string) =>
  database
    .prepare(
      `SELECT outcome,
        COALESCE(json_extract(detail_json, '$.turnState'), '') AS turnState,
        wake_turn_id AS wakeTurnId
      FROM trigger_fires WHERE session_id = ? ORDER BY rowid`,
    )
    .all(parent)
    .map((row) => Schema.decodeUnknownSync(wakeRow)(row));
