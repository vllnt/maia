import type { DatabaseSync } from "node:sqlite";

import {
  type LiveTerminalCreateParameters,
  type LiveTerminalCreateResult,
  liveTerminalCreateResultSchema,
  type LiveTerminalSession,
  liveTerminalSessionSchema,
} from "@maiaos/protocol";

import { requireActiveProject } from "../../../hold/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  commitCommandWithReceiptMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";
import { inImmediateTransaction } from "../../../storage/transaction/index.js";
import {
  commandForResult,
  lifecycleEvent,
  type LiveTerminalMutationRecord,
  LOCAL_USER_ACTOR_ID,
  makeReceipt,
  newId,
  readLiveTerminalMutation,
  updateAcknowledgedMutation,
} from "../live/index.js";
import {
  advanceLiveTerminalSqliteInteger,
  LIVE_TERMINAL_EXECUTION_CAPABILITY,
  readLiveTerminalSession,
} from "../record/index.js";

type WorkspaceSnapshot = {
  readonly projectId: string;
  readonly revision: bigint;
  readonly state: string;
};

const readWorkspaceSnapshot = (
  database: DatabaseSync,
  workspaceId: string,
): WorkspaceSnapshot => {
  const statement = database.prepare(
    `SELECT project_id AS projectId, revision, state
     FROM workspaces WHERE workspace_id = ?`,
  );
  statement.setReadBigInts(true);
  const row = statement.get(workspaceId) as undefined | WorkspaceSnapshot;
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The workspace was not found.",
    );
  }
  if (row.state !== "ready") {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The workspace is not ready for an interactive Terminal.",
      true,
    );
  }
  return row;
};

const requirePreparedCreateIdentity = (
  database: DatabaseSync,
  commandId: string,
  requestDigest: string,
): LiveTerminalMutationRecord => {
  const row = database
    .prepare(
      `SELECT method, request_digest AS requestDigest
       FROM terminal_live_mutations WHERE command_id = ?`,
    )
    .get(commandId) as
    undefined | { readonly method: string; readonly requestDigest: string };
  if (
    row?.method !== "terminal.create" ||
    row?.requestDigest !== requestDigest
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The command identifier belongs to another Terminal mutation.",
    );
  }
  return readLiveTerminalMutation(database, commandId);
};

export type PreparedLiveTerminalCreate = {
  readonly mutation: LiveTerminalMutationRecord;
  readonly session: LiveTerminalSession;
};

type PrepareCreateInput = {
  readonly parameters: LiveTerminalCreateParameters;
  readonly recordedAt: string;
  readonly requestDigest: string;
};

const readExistingPreparedCreate = (
  database: DatabaseSync,
  input: PrepareCreateInput,
): PreparedLiveTerminalCreate | undefined => {
  const existing = database
    .prepare(
      `SELECT command_id FROM terminal_live_mutations WHERE command_id = ?`,
    )
    .get(input.parameters.commandId);
  if (existing === undefined) return;
  const mutation = requirePreparedCreateIdentity(
    database,
    input.parameters.commandId,
    input.requestDigest,
  );
  return {
    mutation,
    session: readLiveTerminalSession(database, mutation.terminalId),
  };
};

const insertTerminalBase = (
  database: DatabaseSync,
  context: {
    readonly input: PrepareCreateInput;
    readonly terminalId: string;
    readonly workspace: WorkspaceSnapshot;
  },
): void => {
  const { input, terminalId, workspace } = context;
  database
    .prepare(
      `INSERT INTO terminals(
        terminal_id, workspace_id, workspace_revision, platform,
        unavailability_code, state, revision, chunk_head, created_at,
        updated_at
      ) VALUES (?, ?, ?, 'darwin', 'terminal_containment_unsupported',
        'unavailable', 1, 0, ?, ?)`,
    )
    .run(
      terminalId,
      input.parameters.workspaceId,
      workspace.revision,
      input.recordedAt,
      input.recordedAt,
    );
};

const insertLiveTerminalAuthority = (
  database: DatabaseSync,
  input: PrepareCreateInput,
  terminalId: string,
): void => {
  database
    .prepare(
      `INSERT INTO terminal_live_generations(
        terminal_id, generation, cleanup_state, cleanup_reason,
        created_at, updated_at
      ) VALUES (?, 1, 'pending', NULL, ?, ?)`,
    )
    .run(terminalId, input.recordedAt, input.recordedAt);
  database
    .prepare(
      `INSERT INTO terminal_live_sessions(
        terminal_id, generation, state, cleanup_state, revision,
        columns, rows, created_at, updated_at
      ) VALUES (?, 1, 'creating', 'pending', 1, ?, ?, ?, ?)`,
    )
    .run(
      terminalId,
      input.parameters.columns,
      input.parameters.rows,
      input.recordedAt,
      input.recordedAt,
    );
};

const insertPreparedCreateMutation = (
  database: DatabaseSync,
  input: PrepareCreateInput,
  terminalId: string,
): void => {
  database
    .prepare(
      `INSERT INTO terminal_live_mutations(
        command_id, terminal_id, generation, mutation_sequence,
        native_operation_sequence, method, request_digest, effect_phase,
        dispatch_state, created_at, updated_at
      ) VALUES (?, ?, 1, 1, 1, 'terminal.create', ?, 'native-effect',
        'prepared', ?, ?)`,
    )
    .run(
      input.parameters.commandId,
      terminalId,
      input.requestDigest,
      input.recordedAt,
      input.recordedAt,
    );
};

const prepareCreateInTransaction = (
  database: DatabaseSync,
  input: PrepareCreateInput,
): PreparedLiveTerminalCreate => {
  const existing = readExistingPreparedCreate(database, input);
  if (existing !== undefined) return existing;
  const workspace = readWorkspaceSnapshot(
    database,
    input.parameters.workspaceId,
  );
  requireActiveProject(database, workspace.projectId);
  const terminalId = newId("terminal");
  insertTerminalBase(database, { input, terminalId, workspace });
  insertLiveTerminalAuthority(database, input, terminalId);
  insertPreparedCreateMutation(database, input, terminalId);
  return {
    mutation: readLiveTerminalMutation(database, input.parameters.commandId),
    session: readLiveTerminalSession(database, terminalId),
  };
};

export const prepareLiveTerminalCreate = (
  database: DatabaseSync,
  input: PrepareCreateInput,
): PreparedLiveTerminalCreate =>
  inImmediateTransaction(database, () =>
    prepareCreateInTransaction(database, input),
  );

const decodeCreateDuplicate = (
  persisted: PersistedCommandResult,
): LiveTerminalCreateResult => {
  const decoded = liveTerminalCreateResultSchema.parse(
    JSON.parse(persisted.resultJson),
  );
  if (decoded.outcome !== "acknowledged") return decoded;
  return liveTerminalCreateResultSchema.parse({
    ...decoded,
    delivery: "duplicate",
    receipt: { ...decoded.receipt, delivery: "duplicate" },
  });
};

type AcknowledgeCreateInput = {
  readonly commandId: string;
  readonly recordedAt: string;
  readonly requestDigest: string;
};

const readAcknowledgableCreate = (
  database: DatabaseSync,
  input: AcknowledgeCreateInput,
) => {
  const mutation = requirePreparedCreateIdentity(
    database,
    input.commandId,
    input.requestDigest,
  );
  const previous = readLiveTerminalSession(database, mutation.terminalId);
  if (
    mutation.mutationSequence === 1 &&
    mutation.nativeOperationSequence === 1 &&
    mutation.dispatchState === "attempted" &&
    previous.state === "creating"
  )
    return { mutation, previous };
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Terminal create acknowledgement is stale.",
  );
};

type AcknowledgableCreate = ReturnType<typeof readAcknowledgableCreate>;

const projectAcknowledgedCreate = (
  input: AcknowledgeCreateInput,
  previous: LiveTerminalSession,
): LiveTerminalSession =>
  liveTerminalSessionSchema.parse({
    ...previous,
    eventHead: String(advanceLiveTerminalSqliteInteger(previous.eventHead)),
    revision: String(advanceLiveTerminalSqliteInteger(previous.revision)),
    state: "running",
    updatedAt: input.recordedAt,
  });

type CreateAcknowledgementContext = AcknowledgableCreate & {
  readonly projected: LiveTerminalSession;
  readonly receiptId: string;
};

const makeCreateReceipt = (
  input: AcknowledgeCreateInput,
  context: CreateAcknowledgementContext,
) =>
  makeReceipt(
    {
      actorId: LOCAL_USER_ACTOR_ID,
      aggregateRevision: "1",
      createdAt: input.recordedAt,
      duplicate: false,
      eventCursor: "0",
      method: "terminal.create",
      receiptId: context.receiptId,
      resultJson: "{}",
      targetId: context.mutation.terminalId,
      targetType: "terminal",
    },
    {
      capability: LIVE_TERMINAL_EXECUTION_CAPABILITY,
      commandId: input.commandId,
      method: "terminal.create",
      mutationSequence: 1,
      nativeAcknowledgement: { fact: "generation_started" },
      nativeOperationSequence: 1,
      operation: "create",
      terminalGeneration: 1,
      terminalId: context.mutation.terminalId,
      terminalRevision: context.projected.revision,
    },
  );

const makeCreateAcknowledgement = (
  input: AcknowledgeCreateInput,
  context: CreateAcknowledgementContext,
) =>
  liveTerminalCreateResultSchema.parse({
    accepted: true,
    delivery: "new",
    method: "terminal.create",
    outcome: "acknowledged",
    receipt: makeCreateReceipt(input, context),
    terminal: context.projected,
  });

type PreparedCreateAcknowledgement = AcknowledgableCreate & {
  readonly projected: LiveTerminalSession;
  readonly receiptId: string;
  readonly result: LiveTerminalCreateResult;
};

const prepareCreateAcknowledgement = (
  database: DatabaseSync,
  input: AcknowledgeCreateInput,
): PreparedCreateAcknowledgement => {
  const authority = readAcknowledgableCreate(database, input);
  const projected = projectAcknowledgedCreate(input, authority.previous);
  const receiptId = newId("receipt");
  return {
    ...authority,
    projected,
    receiptId,
    result: makeCreateAcknowledgement(input, {
      ...authority,
      projected,
      receiptId,
    }),
  };
};

const persistCreateAcknowledgement = (
  database: DatabaseSync,
  input: AcknowledgeCreateInput,
  prepared: PreparedCreateAcknowledgement,
): void => {
  acknowledgeCreateMutation(database, input);
  updateCreateSessionProjection(database, input, prepared);
  assertCreatePostcondition(database, input, prepared);
};

const acknowledgeCreateMutation = (
  database: DatabaseSync,
  input: AcknowledgeCreateInput,
): void => {
  updateAcknowledgedMutation(database, {
    acknowledgement: {
      fact: "generation_started",
      nativeOperationSequence: 1,
    },
    acknowledgementKind: "process-started",
    commandId: input.commandId,
    recordedAt: input.recordedAt,
  });
};

const updateCreateSessionProjection = (
  database: DatabaseSync,
  input: AcknowledgeCreateInput,
  prepared: PreparedCreateAcknowledgement,
): void => {
  database
    .prepare(
      `UPDATE terminal_live_sessions
       SET state = 'running', revision = ?, updated_at = ?
       WHERE terminal_id = ?`,
    )
    .run(
      BigInt(prepared.projected.revision),
      input.recordedAt,
      prepared.mutation.terminalId,
    );
};

const assertCreatePostcondition = (
  database: DatabaseSync,
  input: AcknowledgeCreateInput,
  prepared: PreparedCreateAcknowledgement,
): void => {
  const terminal = lifecycleEvent(
    database,
    prepared.previous,
    input.recordedAt,
  );
  if (JSON.stringify(terminal) === JSON.stringify(prepared.projected)) return;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The Terminal create postcondition is invalid.",
  );
};

const commitCreateAcknowledgement = (
  database: DatabaseSync,
  input: AcknowledgeCreateInput,
  prepared: PreparedCreateAcknowledgement,
): PersistedCommandResult =>
  commitCommandWithReceiptMutation({
    database,
    input: commandForResult({
      commandId: input.commandId,
      expectedRevision: 0n,
      method: "terminal.create",
      requestDigest: input.requestDigest,
      result: prepared.result,
      terminalId: prepared.mutation.terminalId,
    }),
    mutateAfterReceipt: () => {
      persistCreateAcknowledgement(database, input, prepared);
    },
    receiptId: prepared.receiptId,
    recordedAt: input.recordedAt,
  });

export const acknowledgeLiveTerminalCreate = (
  database: DatabaseSync,
  input: AcknowledgeCreateInput,
): LiveTerminalCreateResult => {
  const existing = findPersistedCommand(database, {
    actorId: LOCAL_USER_ACTOR_ID,
    commandId: input.commandId,
    method: "terminal.create",
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined) return decodeCreateDuplicate(existing);
  const prepared = prepareCreateAcknowledgement(database, input);
  const persisted = commitCreateAcknowledgement(database, input, prepared);
  return persisted.duplicate
    ? decodeCreateDuplicate(persisted)
    : prepared.result;
};
