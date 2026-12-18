import type { DatabaseSync } from "node:sqlite";

import {
  SESSION_SCHEMA_VERSION,
  sessionSchema,
  type SessionStartParameters,
  sessionStartParametersSchema,
  type SessionStartResult,
  sessionStartResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  makeSaturatedError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  advanceSignedSqliteInteger,
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import { markSessionActivity } from "../activity/index.js";
import { sessionRuntimePolicy } from "../runtime/index.js";

import type { SessionPiProviderSelection } from "./activation-record.js";
import {
  insertSessionExecutorBinding,
  makeInPlaceSwitchOps,
  readExecutorPlacement,
  requireBindableConnection,
  requireExecutorCapacity,
  requireHostAccount,
  selectExecutorConnection,
  type SessionEffort,
  withEffort,
} from "./executor/index.js";
import {
  projectPersistedSession,
  projectStoredSession,
  type StoredSession,
} from "./projection/index.js";
import {
  clearSessionUsageLimit,
  inTransaction,
  nextSession,
  openQuestionSql,
  pendingApprovalSql,
  readSession,
  refuseHeldSwitchFence,
  requireSessionAdmission,
  requireWorkAdmission,
  SESSION_AGGREGATE_TYPE,
  sessionRuntimeProfile,
  statementWithBigInts,
  updateSessionState,
} from "./record/index.js";
import { requireNotArchived } from "./worktree/index.js";

type StartSessionInput = {
  readonly actorId: string;
  readonly maximumActiveSessions?: number;
  readonly parameters: SessionStartParameters;
  readonly provider?: SessionPiProviderSelection;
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
  session: StoredSession,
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

const startingSession = (
  session: StoredSession,
  recordedAt: string,
): StoredSession => ({
  ...sessionSchema.parse({
    ...projectStoredSession(session),
    revision: advanceSignedSqliteInteger(session.revision).toString(),
    schemaVersion: SESSION_SCHEMA_VERSION,
    state: "starting",
    updatedAt: recordedAt,
  }),
  ...sessionRuntimeProfile(session),
});

const makeStartCommand = (input: {
  readonly command: StartSessionInput;
  readonly session: StoredSession;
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
  resultJson: JSON.stringify(projectStoredSession(input.session)),
  targetId: input.session.id,
  targetType: SESSION_AGGREGATE_TYPE,
});

/** Sessions holding or acquiring a runtime: what the Node's active limit bounds. */
const countActiveActivations = (database: DatabaseSync): number =>
  Schema.decodeUnknownSync(Schema.Struct({ value: Schema.Number }))(
    database
      .prepare(
        `SELECT count(*) AS value FROM session_runtime_activations
         WHERE status IN ('queued', 'launching', 'recovering', 'ready')`,
      )
      .get(),
  ).value;

/** The Node already runs the Sessions its limit allows: the error a start fails with, and its figures. */
const activeCapacityExhausted = (active: number, maximum: number) =>
  makeSaturatedError(undefined, "The active session capacity is exhausted.", {
    measured: active,
    required: maximum,
  });

/**
 * What this Node's ledger says of taking one more Session of an executor: the
 * accounts that can run it and the room under the Node's active limit. It
 * reads and writes nothing; the refusal is the first error a create or a
 * start would fail with.
 */
export const readPlacement = (
  database: DatabaseSync,
  input: {
    readonly executor: string;
    readonly maximumActiveSessions: number;
    readonly recordedAt: string;
  },
) => {
  const accounts = readExecutorPlacement(database, {
    kind: input.executor,
    recordedAt: input.recordedAt,
  });
  const activeSessions = countActiveActivations(database);
  const refusal =
    accounts.refusal ??
    (activeSessions >= input.maximumActiveSessions
      ? activeCapacityExhausted(activeSessions, input.maximumActiveSessions)
      : undefined);
  return {
    ...accounts,
    activeSessions,
    maximumActiveSessions: input.maximumActiveSessions,
    ...(refusal === undefined ? {} : { refusal }),
  };
};

const requireActivationCapacity = (
  database: DatabaseSync,
  maximumActiveSessions: number,
): void => {
  const active = countActiveActivations(database);
  if (active >= maximumActiveSessions)
    throw activeCapacityExhausted(active, maximumActiveSessions);
};

/** The binding a fork's or switch's successor would take; with no account, the Node picks one at the create. */
export type SuccessorExecutor = {
  readonly connectionId?: string;
  readonly effort?: SessionEffort;
  readonly kind: string;
  readonly model?: string;
};

/**
 * Whether this Node would create and start a successor on `executor` now,
 * read without writing: the account it names serves that executor and has a
 * free slot, or, naming none, some account can take it; and the Node runs
 * fewer Sessions than its limit. Throws the error the create or the start
 * would fail with, in their order, so a fork or switch refuses before its
 * Session exists. The create and start check again, so this is a best
 * effort against a race.
 */
export const requireSuccessorStart = (
  database: DatabaseSync,
  input: {
    readonly executor: SuccessorExecutor;
    readonly maximumActiveSessions: number;
    readonly recordedAt: string;
  },
): void => {
  const { connectionId, effort, kind, model } = input.executor;
  if (connectionId === undefined) {
    const { refusal } = readExecutorPlacement(database, {
      kind,
      recordedAt: input.recordedAt,
    });
    if (refusal !== undefined) throw refusal;
    requireActivationCapacity(database, input.maximumActiveSessions);
    return;
  }
  const bound = requireBindableConnection(database, {
    connectionId,
    executor: kind,
    ...(effort === undefined ? {} : { effort }),
    ...(model === undefined ? {} : { model }),
  });
  requireActivationCapacity(database, input.maximumActiveSessions);
  requireExecutorCapacity(database, bound, { recordedAt: input.recordedAt });
};

type ActivationInsert = {
  readonly commandId: string;
  readonly database: DatabaseSync;
  readonly provider?: SessionPiProviderSelection;
  readonly recordedAt: string;
  readonly session: StoredSession;
};

const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;
const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/u;
const sqliteNull = JSON.parse("null") as null;
const validBounded = (value: string, maximumBytes: number): boolean =>
  value.length > 0 && Buffer.byteLength(value, "utf8") <= maximumBytes;

const validPiProvider = (
  provider: SessionPiProviderSelection | undefined,
): boolean =>
  provider !== undefined &&
  validBounded(provider.poolId, 128) &&
  identifierPattern.test(provider.poolId) &&
  validBounded(provider.providerId, 128) &&
  identifierPattern.test(provider.providerId) &&
  validBounded(provider.model, 256) &&
  modelPattern.test(provider.model);

const requireActivationProvider = (
  session: StoredSession,
  provider: SessionPiProviderSelection | undefined,
): void => {
  const valid =
    session.runtime === "codex"
      ? provider === undefined
      : validPiProvider(provider);
  if (!valid) {
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The session provider selection is unavailable.",
    );
  }
};

const requireInitialRuntime = (session: StoredSession): void => {
  if (session.agentDefinitionRef !== undefined)
    throw makeNodeRuntimeError(
      "command_not_implemented",
      "Bound Agent definition runtime policy is not implemented.",
    );
};

/** Initial activation shared by an idle start and a resume before the first start. */
export const insertInitialActivation = (input: ActivationInsert): void => {
  requireInitialRuntime(input.session);
  requireActivationProvider(input.session, input.provider);
  const workingDirectory = readPrimaryWorkingDirectory(
    input.database,
    input.session,
  );
  input.database
    .prepare(
      `INSERT INTO session_runtime_activations(
        session_id, command_id, runtime, profile, status, working_directory,
        provider_pool_id, provider_id, model, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.session.id,
      input.commandId,
      input.session.runtime,
      sessionRuntimeProfile(input.session).profile,
      workingDirectory,
      input.provider?.poolId ?? sqliteNull,
      input.provider?.providerId ?? sqliteNull,
      input.provider?.model ?? sqliteNull,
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
  markSessionActivity(input.database, input.session.id, input.recordedAt);
};

const insertActivation = (input: ActivationInsert): void => {
  insertInitialActivation(input);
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
      session: projectPersistedSession(JSON.parse(result.resultJson)),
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
): StoredSession => {
  const current = readSession(database, parameters.sessionId);
  requireInitialRuntime(current);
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
      `The session revision changed before start: it is now ${current.revision}; retry at that revision with the same command id.`,
      true,
    );
  }
  requireNotArchived(database, current.id);
  refuseHeldSwitchFence(database, current.id);
  return current;
};

type CommitSessionStartInput = {
  readonly command: StartSessionInput;
  readonly current: StoredSession;
  readonly database: DatabaseSync;
  readonly parameters: SessionStartParameters;
  readonly recordedAt: string;
};

/**
 * Resume admits a runtime again, so it passes the same admission and capacity
 * checks as start. A recovering Session already holds its slots.
 */
export const requireStartCapacity = (
  database: DatabaseSync,
  session: StoredSession,
  {
    earlyProbeReset,
    maximumActiveSessions = sessionRuntimePolicy.maximumActiveSessions,
    recordedAt,
  }: {
    readonly earlyProbeReset?: string;
    readonly maximumActiveSessions?: number;
    readonly recordedAt: string;
  },
): void => {
  requireSessionAdmission(database, session);
  if (session.state === "recovering") return;
  requireActivationCapacity(database, maximumActiveSessions);
  if (session.executor !== undefined)
    requireExecutorCapacity(database, session.executor, {
      ...(earlyProbeReset === undefined ? {} : { earlyProbeReset }),
      recordedAt,
    });
};

const commitSessionStart = (
  input: CommitSessionStartInput,
): SessionStartResult => {
  const { command, current, database, parameters, recordedAt } = input;
  const capacity = { ...command, recordedAt };
  requireStartCapacity(database, current, capacity);
  const session = startingSession(current, recordedAt);
  const result = commitCommandWithMutation({
    database,
    input: makeStartCommand({ command, session }),
    mutate: () => {
      refuseHeldSwitchFence(database, current.id);
      requireStartCapacity(database, current, capacity);
      insertActivation({
        commandId: parameters.commandId,
        database,
        ...(command.provider === undefined
          ? {}
          : { provider: command.provider }),
        recordedAt,
        session,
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

const requireSwitchPiProvider = (
  provider: SessionPiProviderSelection | undefined,
): void => {
  if (!validPiProvider(provider))
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The session provider selection is invalid.",
    );
};

const inPlaceSwitchDeps = {
  clearSessionUsageLimit,
  insertSessionExecutorBinding,
  inTransaction,
  nextSession,
  openQuestionSql,
  pendingApprovalSql,
  readSession,
  refuseHeldSwitchFence,
  requireBindableConnection,
  requireExecutorCapacity,
  requireHostAccount,
  requireNotArchived,
  requirePiProvider: requireSwitchPiProvider,
  requireWorkAdmission,
  selectExecutorConnection,
  sessionRuntimeProfile,
  updateSessionState,
  withEffort,
};

export const makeSessionInPlaceSwitch = (
  db: DatabaseSync,
  run: Parameters<typeof makeInPlaceSwitchOps>[1],
  max: number,
) =>
  makeInPlaceSwitchOps(
    {
      db,
      deps: {
        ...inPlaceSwitchDeps,
        requireActiveCapacity: (database) => {
          requireActivationCapacity(database, max);
        },
      },
    },
    run,
  );
