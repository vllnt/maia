import type { DatabaseSync } from "node:sqlite";

import {
  type Session,
  SESSION_SCHEMA_VERSION,
  sessionSchema,
  type SessionStartParameters,
  sessionStartParametersSchema,
  type SessionStartResult,
  sessionStartResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/codec.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal.js";
import { advanceSignedSqliteInteger } from "../../storage/sqlite-integer.js";
import { sessionRuntimePolicy } from "../runtime/policy.js";

import { sessionRuntimeProfile } from "./runtime-profile.js";
import {
  readSession,
  SESSION_AGGREGATE_TYPE,
  statementWithBigInts,
} from "./session-record.js";

type StartSessionInput = {
  readonly actorId: string;
  readonly parameters: SessionStartParameters;
  readonly requestDigest: string;
};

const decodePrimaryCheckout = (
  row: unknown,
  workspaceRevision: string,
): string => {
  try {
    const decoded = Schema.decodeUnknownSync(
      Schema.Struct({ path: Schema.String, revision: Schema.BigInt }),
    )(row);
    if (decoded.revision.toString() !== workspaceRevision) {
      throw makeNodeRuntimeError(
        "storage_conflict",
        "The workspace changed before the session was started.",
        true,
      );
    }
    return decoded.path;
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The session primary checkout is invalid.",
    );
  }
};

const readPrimaryWorkingDirectory = (
  database: DatabaseSync,
  session: Session,
): string =>
  decodePrimaryCheckout(
    statementWithBigInts(
      database,
      `SELECT workspace_checkouts.path AS path, workspaces.revision AS revision
         FROM workspaces JOIN workspace_checkouts
           ON workspace_checkouts.workspace_id = workspaces.workspace_id
         WHERE workspaces.workspace_id = ? AND workspaces.state = 'ready'
           AND workspace_checkouts.role = 'primary'
           AND workspace_checkouts.state = 'ready'`,
    ).get(session.workspaceId),
    session.workspaceRevision,
  );

const startingSession = (session: Session, recordedAt: string): Session =>
  sessionSchema.parse({
    ...session,
    revision: advanceSignedSqliteInteger(session.revision).toString(),
    schemaVersion: SESSION_SCHEMA_VERSION,
    state: "starting",
    updatedAt: recordedAt,
  });

const makeStartCommand = (input: {
  readonly command: StartSessionInput;
  readonly session: Session;
}): PersistedCommand => ({
  actorId: input.command.actorId,
  aggregateId: input.session.id,
  aggregateType: SESSION_AGGREGATE_TYPE,
  commandId: input.command.parameters.commandId,
  eventPayloadJson: JSON.stringify(sessionRuntimeProfile(input.session)),
  eventType: "session.start.requested",
  expectedRevision: BigInt(input.command.parameters.expectedRevision),
  method: "session.start",
  requestDigest: input.command.requestDigest,
  resultJson: JSON.stringify(input.session),
  targetId: input.session.id,
  targetType: SESSION_AGGREGATE_TYPE,
});

const requireActivationCapacity = (database: DatabaseSync): void => {
  const row = database
    .prepare(
      `SELECT count(*) AS value FROM session_runtime_activations
       WHERE status IN ('queued', 'launching', 'recovering', 'ready')`,
    )
    .get();
  const value = Schema.decodeUnknownSync(
    Schema.Struct({ value: Schema.Number }),
  )(row).value;
  if (value >= sessionRuntimePolicy.maximumActiveSessions) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The active session capacity is exhausted.",
      true,
    );
  }
};

type ActivationInsert = {
  readonly commandId: string;
  readonly database: DatabaseSync;
  readonly recordedAt: string;
  readonly session: Session;
  readonly workingDirectory: string;
};

const insertActivationRecord = (input: ActivationInsert): void => {
  input.database
    .prepare(
      `INSERT INTO session_runtime_activations(
        session_id, command_id, runtime, profile, status, working_directory,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?)`,
    )
    .run(
      input.session.id,
      input.commandId,
      input.session.runtime,
      sessionRuntimeProfile(input.session).profile,
      input.workingDirectory,
      input.recordedAt,
      input.recordedAt,
    );
};

const markSessionStarting = (input: ActivationInsert): void => {
  input.database
    .prepare(
      `UPDATE sessions SET state = 'starting', revision = ?, updated_at = ?
       WHERE session_id = ? AND state = 'idle' AND revision = ?`,
    )
    .run(
      BigInt(input.session.revision),
      input.recordedAt,
      input.session.id,
      BigInt(input.session.revision) - 1n,
    );
};

const insertActivation = (input: ActivationInsert): void => {
  insertActivationRecord(input);
  markSessionStarting(input);
};

const startResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): SessionStartResult => {
  try {
    return sessionStartResultSchema.parse({
      delivery: result.duplicate ? "duplicate" : "new",
      method: "session.start",
      receipt: commandReceiptFromPersisted(commandId, result),
      session: sessionSchema.parse(JSON.parse(result.resultJson)),
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted session start result is invalid.",
    );
  }
};

const requireStartableSession = (
  database: DatabaseSync,
  parameters: SessionStartParameters,
): Session => {
  const current = readSession(database, parameters.sessionId);
  if (current.state !== "idle") {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The session is not idle.",
      true,
    );
  }
  if (current.revision !== parameters.expectedRevision) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The session revision changed before start.",
      true,
    );
  }
  return current;
};

const commitSessionStart = (input: {
  readonly command: StartSessionInput;
  readonly current: Session;
  readonly database: DatabaseSync;
  readonly parameters: SessionStartParameters;
  readonly recordedAt: string;
}): SessionStartResult => {
  const { command, current, database, parameters, recordedAt } = input;
  const workingDirectory = readPrimaryWorkingDirectory(database, current);
  requireActivationCapacity(database);
  const session = startingSession(current, recordedAt);
  const result = commitCommandWithMutation({
    database,
    input: makeStartCommand({ command, session }),
    mutate: () => {
      requireActivationCapacity(database);
      insertActivation({
        commandId: parameters.commandId,
        database,
        recordedAt,
        session,
        workingDirectory,
      });
    },
    recordedAt,
  });
  return startResultFromCommand(parameters.commandId, result);
};

export const startSession = (
  database: DatabaseSync,
  input: StartSessionInput,
  recordedAt: string,
): SessionStartResult => {
  const parameters = sessionStartParametersSchema.parse(input.parameters);
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: parameters.commandId,
    method: "session.start",
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined) {
    return startResultFromCommand(parameters.commandId, existing);
  }
  return commitSessionStart({
    command: input,
    current: requireStartableSession(database, parameters),
    database,
    parameters,
    recordedAt,
  });
};

export const sessionStartResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): SessionStartResult => startResultFromCommand(commandId, result);
