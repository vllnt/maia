import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  EXECUTOR_IDS,
  SESSION_SCHEMA_VERSION,
  sessionSchema,
  type SessionSpawnParameters,
  sessionSpawnParametersSchema,
  type SessionSpawnResult,
  sessionSpawnResultSchema,
} from "@maiaos/protocol";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import { markSessionActivity } from "../activity/index.js";

import {
  type CreateSessionInput,
  persistSessionDefinition,
  requireDefinitionSnapshot,
} from "./create.js";
import { createSessionMailbox } from "./mailbox/index.js";
import {
  projectPersistedSession,
  projectStoredSession,
  type StoredSession,
} from "./projection/index.js";
import {
  readSession,
  requireSessionAdmission,
  SESSION_AGGREGATE_TYPE,
  sessionRuntimeProfile,
} from "./record/index.js";

export type SpawnSessionInput = {
  readonly actorId: string;
  readonly definitionSnapshot?: CreateSessionInput["definitionSnapshot"];
  readonly parameters: SessionSpawnParameters;
  readonly piDetected: boolean;
  readonly requestDigest: string;
};

const newSessionId = (): string =>
  `session_${randomUUID().replaceAll("-", "")}`;

const decodePersistedSessionSpawn = (
  commandId: string,
  result: PersistedCommandResult,
): SessionSpawnResult => {
  try {
    const payload = JSON.parse(result.resultJson) as {
      readonly harness: SessionSpawnParameters["harness"];
      readonly parentSessionId: string;
      readonly session: unknown;
    };
    return sessionSpawnResultSchema.parse({
      delivery: result.duplicate ? "duplicate" : "new",
      harness: payload.harness,
      method: "session.spawn",
      parentSessionId: payload.parentSessionId,
      receipt: commandReceiptFromPersisted(commandId, result),
      session: projectPersistedSession(payload.session),
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted session spawn result is invalid.",
    );
  }
};

const requirePiHarness = (
  harness: SessionSpawnParameters["harness"],
  piDetected: boolean,
): void => {
  if (harness !== EXECUTOR_IDS.pi) return;
  if (piDetected) return;
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The Pi harness is not installed.",
  );
};

const insertChildSession = (
  database: DatabaseSync,
  session: StoredSession,
): void => {
  database
    .prepare(
      `INSERT INTO sessions(
        session_id, workspace_id, workspace_revision, runtime, profile, state,
        revision, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      session.id,
      session.workspaceId,
      BigInt(session.workspaceRevision),
      session.runtime,
      sessionRuntimeProfile(session).profile,
      session.state,
      BigInt(session.revision),
      session.createdAt,
      session.updatedAt,
    );
  markSessionActivity(database, session.id, session.createdAt);
};

const insertSpawn = (
  database: DatabaseSync,
  input: {
    readonly childSessionId: string;
    readonly commandId: string;
    readonly createdAt: string;
    readonly harness: SessionSpawnParameters["harness"];
    readonly parentSessionId: string;
  },
): void => {
  database
    .prepare(
      `INSERT INTO session_spawns(
        child_session_id, parent_session_id, harness, command_id, created_at
      ) VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      input.childSessionId,
      input.parentSessionId,
      input.harness,
      input.commandId,
      input.createdAt,
    );
};

const makeSpawnCommand = (input: {
  readonly actorId: string;
  readonly child: StoredSession;
  readonly commandId: string;
  readonly harness: SessionSpawnParameters["harness"];
  readonly parentSessionId: string;
  readonly requestDigest: string;
}): PersistedCommand => ({
  actorId: input.actorId,
  aggregateId: input.child.id,
  aggregateType: SESSION_AGGREGATE_TYPE,
  commandId: input.commandId,
  eventPayloadJson: JSON.stringify({
    harness: input.harness,
    parentSessionId: input.parentSessionId,
    projectId: input.child.projectId,
    workspaceId: input.child.workspaceId,
  }),
  eventType: "session.spawned",
  expectedRevision: 0n,
  method: "session.spawn",
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify({
    harness: input.harness,
    parentSessionId: input.parentSessionId,
    session: projectStoredSession(input.child),
  }),
  targetId: input.child.id,
  targetType: SESSION_AGGREGATE_TYPE,
});

const makeChildSession = (
  parameters: SessionSpawnParameters,
  parent: StoredSession,
  recordedAt: string,
): StoredSession => ({
  ...sessionSchema.parse({
    createdAt: recordedAt,
    ...(parameters.definitionRef === undefined
      ? {}
      : { agentDefinitionRef: parameters.definitionRef }),
    id: newSessionId(),
    parentSessionId: parameters.parentSessionId,
    projectId: parent.projectId,
    revision: "1",
    schemaVersion: SESSION_SCHEMA_VERSION,
    state: "idle",
    updatedAt: recordedAt,
    workspaceId: parameters.workspaceId,
    workspaceRevision: parent.workspaceRevision,
  }),
  profile: "pi-rpc",
  runtime: EXECUTOR_IDS.pi,
});

type SpawnCommitInput = SpawnSessionInput & {
  readonly child: StoredSession;
  readonly recordedAt: string;
};

const persistChildSession = (
  database: DatabaseSync,
  input: SpawnCommitInput,
): void => {
  const { child, definitionSnapshot, parameters, recordedAt } = input;
  requireSessionAdmission(database, child);
  insertChildSession(database, child);
  persistSessionDefinition(database, child.id, definitionSnapshot);
  createSessionMailbox(database, {
    recordedAt,
    sessionId: child.id,
    workspaceId: child.workspaceId,
  });
  insertSpawn(database, {
    childSessionId: child.id,
    commandId: parameters.commandId,
    createdAt: recordedAt,
    harness: parameters.harness,
    parentSessionId: parameters.parentSessionId,
  });
};

const commitSpawn = (
  database: DatabaseSync,
  input: SpawnCommitInput,
): PersistedCommandResult =>
  commitCommandWithMutation({
    database,
    input: makeSpawnCommand({
      actorId: input.actorId,
      child: input.child,
      commandId: input.parameters.commandId,
      harness: input.parameters.harness,
      parentSessionId: input.parameters.parentSessionId,
      requestDigest: input.requestDigest,
    }),
    mutate: () => {
      persistChildSession(database, input);
    },
    recordedAt: input.recordedAt,
  });

const requireSpawnParent = (
  database: DatabaseSync,
  parameters: SessionSpawnParameters,
): StoredSession => {
  const parent = readSession(database, parameters.parentSessionId);
  if (parent.workspaceId !== parameters.workspaceId) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The parent Session does not belong to that workspace.",
    );
  }
  return parent;
};

export const spawnSession = (
  database: DatabaseSync,
  input: SpawnSessionInput,
  recordedAt: string,
): SessionSpawnResult => {
  const parameters = sessionSpawnParametersSchema.parse(input.parameters);
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: parameters.commandId,
    method: "session.spawn",
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined) {
    return decodePersistedSessionSpawn(parameters.commandId, existing);
  }
  const snapshot = requireDefinitionSnapshot(input, parameters);
  requirePiHarness(parameters.harness, input.piDetected);
  const parent = requireSpawnParent(database, parameters);
  const child = makeChildSession(parameters, parent, recordedAt);
  const result = commitSpawn(database, {
    ...input,
    child,
    definitionSnapshot: snapshot,
    parameters,
    recordedAt,
  });
  return decodePersistedSessionSpawn(parameters.commandId, result);
};

export const sessionSpawnResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): SessionSpawnResult => decodePersistedSessionSpawn(commandId, result);
