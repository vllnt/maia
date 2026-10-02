import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  SESSION_SCHEMA_VERSION,
  type SessionCreateParameters,
  sessionCreateParametersSchema,
  type SessionCreateResult,
  sessionCreateResultSchema,
  sessionSchema,
} from "@maiaos/protocol";
import {
  type AgentDefinitionSnapshot,
  agentDefinitionSnapshotSchema,
} from "@maiaos/protocol/agent-definition";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  insertSessionLineage,
  requireChildAdmission,
  type SessionLineage,
} from "../../session-guard/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";

import {
  insertSessionExecutorBinding,
  requireBindableConnection,
  selectExecutorConnection,
  type SessionExecutor,
} from "./executor/index.js";
import { createSessionMailbox } from "./mailbox/index.js";
import {
  projectPersistedSession,
  projectStoredSession,
  type StoredSession,
} from "./projection/index.js";
import {
  requireSessionAdmission,
  SESSION_AGGREGATE_TYPE,
  sessionRuntimeProfile,
  statementWithBigInts,
} from "./record/index.js";

export type CreateSessionInput = {
  readonly actorId: string;
  readonly definitionSnapshot?: AgentDefinitionSnapshot;
  readonly parameters: SessionCreateParameters;
  /** Stamped by the Node when a Session's own credential creates a child. */
  readonly parentSessionId?: string;
  readonly requestDigest: string;
};

const workspaceSnapshotRowSchema = Schema.Struct({
  projectId: Schema.String,
  revision: Schema.BigInt,
  state: Schema.String,
});
const decodeWorkspaceSnapshotRow = Schema.decodeUnknownSync(
  workspaceSnapshotRowSchema,
);

const newSessionId = (): string =>
  `session_${randomUUID().replaceAll("-", "")}`;

const readWorkspaceSnapshot = (
  database: DatabaseSync,
  workspaceId: string,
): typeof workspaceSnapshotRowSchema.Type => {
  const row = statementWithBigInts(
    database,
    `SELECT project_id AS projectId, revision, state
     FROM workspaces WHERE workspace_id = ?`,
  ).get(workspaceId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The workspace was not found.",
    );
  }
  const workspace = decodeWorkspaceSnapshotRow(row);
  if (workspace.state !== "ready") {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The workspace is not ready for a session.",
      true,
    );
  }
  return workspace;
};

const makeSession = ({
  executor,
  parameters,
  recordedAt,
  workspace,
}: {
  readonly executor?: SessionExecutor;
  readonly parameters: SessionCreateParameters;
  readonly recordedAt: string;
  readonly workspace: typeof workspaceSnapshotRowSchema.Type;
}): StoredSession => ({
  ...sessionSchema.parse({
    createdAt: recordedAt,
    ...(parameters.definitionRef === undefined
      ? {}
      : { agentDefinitionRef: parameters.definitionRef }),
    ...(executor === undefined ? {} : { executor }),
    id: newSessionId(),
    projectId: workspace.projectId,
    revision: "1",
    schemaVersion: SESSION_SCHEMA_VERSION,
    state: "idle",
    updatedAt: recordedAt,
    workspaceId: parameters.workspaceId,
    workspaceRevision: workspace.revision.toString(),
  }),
  ...(executor === undefined
    ? { profile: "pi-rpc", runtime: "pi" }
    : { profile: "codex", runtime: "codex" }),
});

const makeSessionCreateCommand = (input: {
  readonly command: CreateSessionInput;
  readonly session: StoredSession;
}): PersistedCommand => ({
  actorId: input.command.actorId,
  aggregateId: input.session.id,
  aggregateType: SESSION_AGGREGATE_TYPE,
  commandId: input.command.parameters.commandId,
  eventPayloadJson: JSON.stringify({
    ...(input.session.agentDefinitionRef === undefined
      ? {}
      : { agentDefinitionRef: input.session.agentDefinitionRef }),
    ...(input.session.executor === undefined
      ? {}
      : { executor: input.session.executor }),
    projectId: input.session.projectId,
    ...sessionRuntimeProfile(input.session),
    workspaceId: input.session.workspaceId,
    workspaceRevision: input.session.workspaceRevision,
  }),
  eventType: "session.created",
  expectedRevision: 0n,
  method: "session.create",
  requestDigest: input.command.requestDigest,
  resultJson: JSON.stringify(projectStoredSession(input.session)),
  targetId: input.session.id,
  targetType: SESSION_AGGREGATE_TYPE,
});

const requireUnchangedWorkspace = (
  database: DatabaseSync,
  session: StoredSession,
): void => {
  const workspace = readWorkspaceSnapshot(database, session.workspaceId);
  if (
    workspace.projectId !== session.projectId ||
    workspace.revision.toString() !== session.workspaceRevision
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The workspace changed before the session was created.",
      true,
    );
  }
};

const insertSession = (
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
};

const decodePersistedSessionCreate = (
  commandId: string,
  result: PersistedCommandResult,
): SessionCreateResult => {
  try {
    return sessionCreateResultSchema.parse({
      delivery: result.duplicate ? "duplicate" : "new",
      method: "session.create",
      receipt: commandReceiptFromPersisted(commandId, result),
      session: projectPersistedSession(JSON.parse(result.resultJson)),
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted session creation result is invalid.",
    );
  }
};

/**
 * A child passes its parent's depth and live-children guards inside the
 * create transaction; an operator's Session starts a lineage at depth 1.
 */
const admitLineage = (
  database: DatabaseSync,
  input: Pick<CreateSessionInput, "parameters" | "parentSessionId">,
): SessionLineage => {
  const role = input.parameters.role ?? "worker";
  return input.parentSessionId === undefined
    ? { depth: 1, role }
    : requireChildAdmission(database, {
        parentSessionId: input.parentSessionId,
        role,
        workspaceId: input.parameters.workspaceId,
      });
};

type PersistInput = Pick<
  CreateSessionInput,
  "parameters" | "parentSessionId"
> & {
  readonly session: StoredSession;
};

const persistSessionAndMailbox = (
  database: DatabaseSync,
  input: PersistInput,
  recordedAt: string,
): void => {
  const { session } = input;
  requireUnchangedWorkspace(database, session);
  requireSessionAdmission(database, session);
  const lineage = admitLineage(database, input);
  // The deferred foreign key lets the binding admit the reserved runtime pair.
  if (session.executor !== undefined)
    insertSessionExecutorBinding(database, {
      executor: requireBindableConnection(database, {
        connectionId: session.executor.connectionId,
        executor: session.executor.kind,
        ...(session.executor.model === undefined
          ? {}
          : { model: session.executor.model }),
      }),
      recordedAt,
      sessionId: session.id,
    });
  insertSession(database, session);
  insertSessionLineage(database, session.id, lineage);
  createSessionMailbox(database, {
    recordedAt,
    sessionId: session.id,
    workspaceId: session.workspaceId,
  });
};

export const requireDefinitionSnapshot = (
  input: Pick<CreateSessionInput, "definitionSnapshot">,
  parameters: Pick<SessionCreateParameters, "definitionRef">,
) => {
  const snapshot =
    input.definitionSnapshot === undefined
      ? undefined
      : agentDefinitionSnapshotSchema.parse(input.definitionSnapshot);
  if (
    (snapshot === undefined) !== (parameters.definitionRef === undefined) ||
    (snapshot !== undefined &&
      (snapshot.reference.key !== parameters.definitionRef?.key ||
        snapshot.reference.version !== parameters.definitionRef?.version ||
        snapshot.reference.contentDigest !==
          parameters.definitionRef?.contentDigest))
  ) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "A Node-verified Agent definition snapshot is required.",
    );
  }
  return snapshot;
};

export const persistSessionDefinition = (
  database: DatabaseSync,
  sessionId: string,
  snapshot: AgentDefinitionSnapshot | undefined,
): void => {
  if (snapshot === undefined) return;
  database
    .prepare(
      "INSERT INTO session_agent_definitions(session_id, snapshot_json) VALUES (?, ?)",
    )
    .run(sessionId, JSON.stringify(snapshot));
};

/** A named account (a gateway with its executor and model), or the account the Node picks for an executor kind. */
const executorFor = (
  database: DatabaseSync,
  parameters: SessionCreateParameters,
  recordedAt: string,
): { readonly executor?: SessionExecutor } => {
  if (parameters.connectionId !== undefined)
    return {
      executor: requireBindableConnection(database, {
        connectionId: parameters.connectionId,
        ...(parameters.executor === undefined
          ? {}
          : { executor: parameters.executor }),
        ...(parameters.model === undefined ? {} : { model: parameters.model }),
      }),
    };
  return parameters.executor === undefined
    ? {}
    : {
        executor: selectExecutorConnection(
          database,
          parameters.executor,
          recordedAt,
        ),
      };
};

const prepareSession = (
  database: DatabaseSync,
  parameters: SessionCreateParameters,
  recordedAt: string,
): StoredSession =>
  makeSession({
    ...executorFor(database, parameters, recordedAt),
    parameters,
    recordedAt,
    workspace: readWorkspaceSnapshot(database, parameters.workspaceId),
  });

export const createSession = (
  database: DatabaseSync,
  input: CreateSessionInput,
  recordedAt: string,
): SessionCreateResult => {
  const parameters = sessionCreateParametersSchema.parse(input.parameters);
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: parameters.commandId,
    method: "session.create",
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined) {
    return decodePersistedSessionCreate(parameters.commandId, existing);
  }
  const snapshot = requireDefinitionSnapshot(input, parameters);
  // A tripped guard names its limit before account selection can fail first.
  const lineage = { ...input, parameters };
  admitLineage(database, lineage);
  const session = prepareSession(database, parameters, recordedAt);
  const result = commitCommandWithMutation({
    database,
    input: makeSessionCreateCommand({ command: input, session }),
    mutate: () => {
      persistSessionAndMailbox(database, { ...lineage, session }, recordedAt);
      persistSessionDefinition(database, session.id, snapshot);
    },
    recordedAt,
  });
  return decodePersistedSessionCreate(parameters.commandId, result);
};

export const sessionCreateResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): SessionCreateResult => decodePersistedSessionCreate(commandId, result);
